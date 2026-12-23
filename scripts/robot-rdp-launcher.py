#!/usr/bin/env python3
import base64
import binascii
import configparser
import ipaddress
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


TOKEN_PATTERN = re.compile(r"^[A-Za-z0-9_-]{43}$")
ROBOT_ID_PATTERN = re.compile(r"^[\da-f-]{36}$", re.IGNORECASE)


def parse_launch_uri(value):
    uri = urllib.parse.urlsplit(value)
    if uri.scheme != "robot-rdp" or uri.netloc != "launch" or uri.path:
        raise ValueError("This is not a valid robot RDP launch link.")

    query = urllib.parse.parse_qs(uri.query, strict_parsing=True)
    if set(query) != {"server", "token"} or any(len(values) != 1 for values in query.values()):
        raise ValueError("The launch link is incomplete.")

    server = urllib.parse.urlsplit(query["server"][0])
    if (
        server.scheme not in {"http", "https"}
        or not server.hostname
        or server.username is not None
        or server.password is not None
        or server.path not in {"", "/"}
        or server.query
        or server.fragment
    ):
        raise ValueError("The launch link has an invalid server address.")
    if not TOKEN_PATTERN.fullmatch(query["token"][0]):
        raise ValueError("The one-time launch authorization is invalid.")

    return server.geturl().rstrip("/"), query["token"][0]


def consume_launch_token(server, token):
    request = urllib.request.Request(
        f"{server}/api/rdp-launch/consume",
        data=json.dumps({"token": token}).encode("utf-8"),
        headers={"Content-Type": "application/json", "Accept": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            result = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        try:
            result = json.loads(error.read().decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            result = {}
        raise RuntimeError(result.get("error", "Could not retrieve the one-time RDP credentials.")) from error
    except urllib.error.URLError as error:
        raise RuntimeError("Cannot reach the robot-monitor server from this computer.") from error

    if not isinstance(result, dict):
        raise RuntimeError("The server returned an invalid RDP connection.")
    return result


def encrypt_remmina_password(password):
    config_directory = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config"))
    preferences = configparser.ConfigParser(interpolation=None)
    preferences_path = config_directory / "remmina" / "remmina.pref"
    if not preferences.read(preferences_path, encoding="utf-8"):
        raise RuntimeError("Remmina preferences were not found on this computer.")
    if not preferences.has_option("remmina_pref", "secret"):
        raise RuntimeError("Remmina's local encryption key is missing; open Remmina and try again.")
    try:
        secret = base64.b64decode(preferences.get("remmina_pref", "secret"), validate=True)
    except (binascii.Error, configparser.Error) as error:
        raise RuntimeError("Remmina's local encryption key is invalid.") from error
    if len(secret) < 32:
        raise RuntimeError("Remmina's local encryption key is invalid.")

    openssl = shutil.which("openssl")
    if not openssl:
        raise RuntimeError("OpenSSL is required to encrypt the Remmina password.")
    password_bytes = password.encode("utf-8")
    padded_password = password_bytes + b"\0" * (8 - len(password_bytes) % 8)
    encrypted = subprocess.run(
        [
            openssl,
            "enc",
            "-des-ede3-cbc",
            "-K",
            secret[:24].hex(),
            "-iv",
            secret[24:32].hex(),
            "-nopad",
            "-nosalt",
        ],
        input=padded_password,
        capture_output=True,
        timeout=10,
        check=False,
    )
    if encrypted.returncode != 0 or len(encrypted.stdout) != len(padded_password):
        raise RuntimeError("The saved password could not be encrypted for Remmina.")
    return base64.b64encode(encrypted.stdout).decode("ascii")


def build_remmina_profile(connection):
    robot_id = connection.get("robotId")
    host = connection.get("host")
    port = connection.get("port")
    username = connection.get("username")
    password = connection.get("password")
    if (
        not isinstance(robot_id, str)
        or not ROBOT_ID_PATTERN.fullmatch(robot_id)
        or not isinstance(host, str)
        or not isinstance(username, str)
        or not isinstance(password, str)
    ):
        raise ValueError("The server returned incomplete RDP credentials.")
    if not username or not password or any(ord(char) < 32 or ord(char) == 127 for char in username + password):
        raise ValueError("The saved RDP credentials are invalid.")
    try:
        ipaddress.ip_address(host)
    except ValueError as error:
        raise ValueError("The saved RDP server address is invalid.") from error
    if isinstance(port, str) and port.isascii() and port.isdecimal():
        port = int(port)
    if not isinstance(port, int) or isinstance(port, bool) or not 1 <= port <= 65535:
        raise ValueError("The saved RDP port is invalid.")
    if len(password.encode("utf-8")) > 254:
        raise ValueError("Remmina's local password encryption supports passwords up to 254 UTF-8 bytes.")

    if not shutil.which("remmina"):
        raise RuntimeError("Remmina is not installed on this computer.")
    encrypted_password = encrypt_remmina_password(password)

    formatted_host = f"[{host}]" if ":" in host else host
    profile_directory = Path(
        os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config"),
    ) / "robot-monitor" / "remmina-profiles"
    profile_directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(profile_directory, 0o700)
    profile_path = profile_directory / f"{robot_id}.remmina"
    escaped_username = username.replace("\\", "\\\\")
    profile_contents = "\n".join(
        [
            "[remmina]",
            f"name=Robot monitor {robot_id}",
            "protocol=RDP",
            f"server={formatted_host}:{port}",
            f"username={escaped_username}",
            f"password={encrypted_password}",
            "resolution_mode=1",
            "window_maximize=1",
            "",
        ],
    )
    profile_path.write_text(profile_contents, encoding="utf-8")
    os.chmod(profile_path, 0o600)
    return str(profile_path)


def launch_remmina(profile_path):
    remmina = shutil.which("remmina")
    if not remmina:
        raise RuntimeError("Remmina is not installed on this computer.")
    subprocess.Popen(
        [remmina, "--connect", profile_path],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )


def report_error(message):
    notify_send = shutil.which("notify-send")
    if notify_send:
        result = subprocess.run(
            [notify_send, "Robot monitor RDP", message],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=5,
            check=False,
        )
        if result.returncode == 0:
            return
    print(f"Robot monitor RDP: {message}", file=sys.stderr)


def main(arguments):
    if len(arguments) != 1:
        raise ValueError("The launch link is missing.")
    server, token = parse_launch_uri(arguments[0])
    connection = consume_launch_token(server, token)
    launch_remmina(build_remmina_profile(connection))


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired) as error:
        report_error(str(error))
        sys.exit(1)
