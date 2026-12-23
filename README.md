# 机器人在线监控

基于 Node.js 的机器人监控与共享清单服务。设备清单、位置和 RDP 凭据保存在本机 `data/` 目录，不依赖 Docker。

## 运行要求

- Node.js 24
- Linux 或 macOS，系统中可执行 `ping`
- Ubuntu/Linux 桌面电脑需安装 Remmina、OpenSSL 和本机助手；Windows 使用系统自带的 `mstsc.exe` 查看连接信息后手动连接，无需安装助手。

## 首次配置

1. 在项目根目录复制配置：

   ```sh
   cp .env.example .env
   chmod 600 .env
   ```

2. 编辑项目根目录的 `.env`：

   ```dotenv
   HOST=0.0.0.0
   PORT=11342
   APP_USERNAME=admin
   APP_PASSWORD=REPLACE_WITH_A_RANDOM_PASSWORD_AT_LEAST_16_CHARS
   DATA_DIR=./data
   ```

   可修改的路径和用途：

   - `HOST`：监听地址；局域网部署使用 `0.0.0.0`。
   - `PORT`：网页端口；默认 `11342`。
   - `APP_USERNAME` / `APP_PASSWORD`：管理员登录账号和密码；管理员密码至少 16 个字符。
   - `DATA_DIR`：机器人清单、凭据和普通用户账号目录，可改为绝对路径，例如 `/srv/robot-monitor/data`。

3. 安装依赖并启动：

   ```sh
   npm install
   npm start
   ```

4. 浏览器访问：

   ```text
   http://服务器IP:11342
   ```

   建议仅在受信任内网使用；如需 HTTPS，请在 Node 前使用单位现有反向代理。

## 部署到其他电脑

先区分两种用途：

1. **服务器电脑**运行网页和 API，并保存共享清单及 RDP 凭据。同一批用户应访问同一台服务器。
2. **桌面电脑**运行浏览器和远程桌面客户端。Ubuntu/Linux 使用 Remmina（需要安装一次本机助手）；Windows 使用系统自带的 Windows 远程桌面（mstsc.exe），不需要安装项目助手。

例如：服务器地址为 `192.168.1.20`，网页端口为 `11342`，用户的桌面电脑访问 `http://192.168.1.20:11342`，然后由桌面电脑上的远程桌面客户端直接连接机器人 `10.60.252.170:3389`。这三个地址分别是服务器地址、网页端口和机器人 RDP 地址，不要混淆。

### A. 在新电脑部署网页服务器

#### 需要下载/复制的项目文件

把当前版本的项目源码复制到服务器。需要的文件和目录如下：

```text
server.js
app.js
index.html
style.css
package.json
package-lock.json
.env.example
scripts/
README.md
```

如果正在一台已有项目文件的电脑上打包，可以在项目根目录运行：

```sh
tar -czf /tmp/robot-monitor-source.tar.gz \
  server.js app.js index.html style.css package.json package-lock.json \
  .env.example scripts README.md
scp /tmp/robot-monitor-source.tar.gz serveruser@192.168.1.20:/tmp/
```

然后在新服务器解包。把 `serveruser` 和 IP 换成实际的 SSH 用户名和服务器地址：

```sh
mkdir -p "$HOME/robot_location"
tar -xzf /tmp/robot-monitor-source.tar.gz -C "$HOME/robot_location"
cd "$HOME/robot_location"
```

不要把旧电脑的 `.env` 发给其他人或放进公开下载包；不要复制 `node_modules/` 或 `.venv/`。如果是**搬迁现有服务器**并要保留机器人清单和凭据，则另外通过受保护的 SSH 通道复制旧服务器的 `DATA_DIR`（默认是项目下的 `data/`），见下方“保留原来的设备数据”。

#### 安装并启动

服务器需要 Node.js 24 或更新版本，以及系统 `ping` 命令。Ubuntu 示例：

```sh
sudo apt update
sudo apt install -y iputils-ping openssl
node --version     # 应为 v24 或更新版本
npm --version
```

从可信的 Node.js 安装渠道安装 Node.js 24 后，进入项目目录。假设项目放在 `~/robot_location`：

```sh
cd ~/robot_location
cp .env.example .env
chmod 600 .env
nano .env
```

配置示例（将示例地址、账号和密码换成自己的值）：

```dotenv
HOST=0.0.0.0
PORT=11342
APP_USERNAME=admin
APP_PASSWORD=在服务器上单独生成的随机强密码至少16个字符
DATA_DIR=/home/你的Linux用户名/robot-monitor-data
```

可以在服务器上生成随机密码，然后把生成的结果粘贴到 `.env` 的 `APP_PASSWORD=` 后面：

```sh
openssl rand -base64 24
```

`APP_PASSWORD` 至少 16 个字符，不能包含换行或控制字符。不要使用上面的说明文字作为密码。`DATA_DIR` 建议使用绝对路径；先用运行 Node 服务的普通用户创建目录：

```sh
mkdir -p "$HOME/robot-monitor-data"
chmod 700 "$HOME/robot-monitor-data"
```

安装锁定版本的依赖并启动：

```sh
npm ci
npm start
```

同一局域网的其他电脑在浏览器打开 `http://192.168.1.20:11342`（把地址换成服务器实际 IP），使用 `.env` 中的账号登录。若启用 UFW，只允许可信内网访问示例端口；按实际子网调整：

```sh
sudo ufw allow from 192.168.1.0/24 to any port 11342 proto tcp
```

不要将未启用 HTTPS 的服务直接暴露到公网。跨电脑传输连接授权及凭据时，应通过单位现有的 HTTPS 反向代理访问。

#### 保留原来的设备数据

代码更新或换服务器时，**保留现有 `.env` 和整个 `DATA_DIR`**。设备清单在 `robots.json`，RDP 凭据在 `credentials/`，新增的普通用户账号在 `users.json`。更新前停止服务，并先在服务器本机创建受保护的备份：

```sh
# 将路径替换为 .env 中 DATA_DIR 的实际路径
tar -czf "$HOME/robot-monitor-data-backup-$(date +%Y%m%d-%H%M%S).tar.gz" \
  -C /home/你的Linux用户名/robot-monitor-data .
chmod 600 "$HOME"/robot-monitor-data-backup-*.tar.gz
```

不要把备份包放到网页可访问目录或公开分享。只更新源码文件，不要用新项目包里的空 `data/` 覆盖服务器数据，也不要覆盖 `.env`。新版会兼容旧的 `robots.json`；设备版本号会在首次保存时自动生成。机器人清单使用版本校验，旧页面或其他页面基于过期清单保存时，服务器会拒绝本次保存，而不是覆盖较新的设备数据。

迁移服务器时，停止旧服务并备份后，在新旧服务器都安装 `rsync`，并确认新服务器上的运行账号有权读取复制后的目录。示例：从旧服务器的 `/srv/robot-monitor/data/` 复制到新服务器的 `/home/新用户名/robot-monitor-data/`：

```sh
# 在新服务器运行；替换用户名和旧服务器地址
sudo apt install -y rsync
mkdir -p "$HOME/robot-monitor-data"
rsync -a olduser@192.168.1.10:/srv/robot-monitor/data/ "$HOME/robot-monitor-data/"
chmod 700 "$HOME/robot-monitor-data"
chmod 700 "$HOME/robot-monitor-data/credentials"
find "$HOME/robot-monitor-data/credentials" -type f -name '*.json' -exec chmod 600 {} +
```

然后确认新服务器 `.env` 的 `DATA_DIR` 指向刚复制的目录。不要把数据目录或 `.env` 上传到公共文件分享服务。

### B. 在桌面电脑安装本机连接助手

每台通过网页按钮发起 RDP 的桌面电脑都要做一次；只需复制项目里的 `scripts/` 目录，不需要在桌面电脑启动网页服务器。

#### Ubuntu/Linux

Ubuntu/Linux 仍使用 Remmina。需要 Python 3、Remmina、OpenSSL 和 `xdg-mime`：

```sh
sudo apt update
sudo apt install -y python3 remmina openssl xdg-utils
```

从上一步的项目包中取出，或从服务器安全复制以下文件，确保它们仍在同一个 `scripts/` 目录：

```text
scripts/robot-rdp-launcher.py
scripts/install-remmina-helper.sh
```

例如，在桌面电脑上从可 SSH 访问的服务器复制（将路径和用户名替换为实际值）：

```sh
mkdir -p ~/robot-rdp-helper
scp -r serveruser@192.168.1.20:/home/serveruser/robot_location/scripts ~/robot-rdp-helper/
```

先打开 Remmina 一次，再在桌面电脑以**当前桌面用户**运行安装器；不要加 `sudo`：

```sh
cd ~/robot-rdp-helper
bash scripts/install-remmina-helper.sh
xdg-mime query default x-scheme-handler/robot-rdp
```

安装器会把助手放入当前用户的 `~/.local/bin/`，并注册 `robot-rdp://` 协议。浏览器第一次连接时，允许它打开外部应用。以后网页点击“本机 Remmina 连接”，由这台桌面电脑发起连接；每个 Linux 桌面用户需各自安装一次。

#### Windows

Windows 不需要安装 Remmina 或本机助手。登录网页后点击设备卡片上的“显示远程连接信息”，即可查看机器人的 IP 地址和端口、用户名及密码；网页不会下载连接文件，也不会自动启动远程桌面。

浏览器可以识别 Windows 或 Linux 系统类型，但通常不会告知 Linux 的发行版；因此 Linux 会按 Ubuntu 的 Remmina 流程处理。

### C. 后续更新

- **只更新网页/服务端代码：**先按“保留原来的设备数据”备份，并停止服务。只替换新版本的 `server.js`、`app.js`、`index.html`、`style.css`、`package.json`、`package-lock.json` 和需要更新的 `scripts/`；**不要覆盖 `.env` 或 `DATA_DIR`**。运行 `npm ci` 后重启服务，确认机器人数量、设备编号和配置正常，再让用户刷新浏览器。若发现数据异常，先停止服务并从刚才的备份恢复 `DATA_DIR`，不要继续写入。
- **更新了 Ubuntu 本机连接助手：**把新的 `scripts/` 目录复制到每台 Ubuntu/Linux 桌面电脑，然后重新运行 `bash scripts/install-remmina-helper.sh`。Windows 不安装助手。
- **搬迁服务器并保留设备：**除新版本源码外，还需安全迁移旧的 `DATA_DIR`，并让新 `.env` 指向它；不要用空数据目录覆盖旧数据。
- **仅仅新增另一台访问电脑：**不需要另部署 Node 服务。Ubuntu/Linux 安装 B 节的 Remmina 助手；Windows 直接用浏览器访问现有服务器地址，点击远程按钮查看连接信息。

网页服务器能 Ping 到机器人，不代表桌面电脑能 RDP 到机器人。实际远程连接要求桌面电脑所在网络可到达机器人 IP 的 RDP 端口（通常为 TCP `3389`），并且机器人端防火墙允许连接。

### 端口 11342 已被占用

先确认占用进程：

```sh
sudo ss -ltnp 'sport = :11342'
```

如果占用进程是旧的或重复启动的本项目进程，先停止旧终端中的 `npm start` 或停止对应 systemd 服务，然后重新启动：

```sh
npm start
```

如果仍需改用其他端口，例如 `3001`：

```dotenv
PORT=3001
```

修改后重启 `npm start`，并访问 `http://服务器IP:3001`。

### 后台长期运行

前台运行适合测试；长期运行可使用 `systemd` 或在终端中运行：

```sh
nohup npm start > robot-monitor.log 2>&1 &
```

不使用 `sudo npm start`，普通用户运行即可。

## 使用

- 管理员账号和密码来自项目根目录的 `.env`；普通用户账号由管理员在网页中创建。
- `.env` 中的管理员可以添加、修改、拖动和删除机器人，并管理普通用户账号。
- 管理员可在“用户管理”中新增、删除用户，调整用户类型或重设密码。操作用户可查看状态、立即检测、查看远程信息和发起连接；只读用户可查看机器人位置、IP、在线状态和在线统计，也可检测机器人清单中的设备，但不可查看远程信息或发起连接。
- 新建或重设的用户密码至少 8 个字符，并以加盐哈希保存在 `DATA_DIR/users.json`；用户类型或密码被修改、账号被删除后，其已有会话会立即失效。
- 可为每台机器人填写独立的备注编号，用于识别设备；该编号不影响连接地址或内部记录 ID。
- 网页服务器启动时会立即检测设备，之后每 60 秒共享刷新一次状态，每批最多并发检测 5 台；在线状态不依赖操作用户保持网页打开。RDP 连接由访问网页的电脑直接发起，不受服务器 Ping 状态限制。
- 登录前网页会检测控制电脑的系统类型；Windows 点击远程按钮显示 IP 地址、用户名和密码，不下载文件；Ubuntu/Linux 保持 Remmina 流程。
- Windows 连接信息只对已登录用户显示。Ubuntu Remmina 仍通过 `robot-rdp://` 本机助手自动登录。
- 第一次使用前，在访问网页的 Ubuntu/Linux 电脑上，将 `scripts/` 目录复制到该电脑并运行 `bash scripts/install-remmina-helper.sh`。此操作不需要 sudo；每个桌面用户各安装一次。浏览器首次调用时可能要求允许打开外部应用。
- Ubuntu 助手使用 60 秒有效、只能消费一次的授权，从网页服务器取回连接凭据；密码不放入网页链接。Windows 登录后可直接查看连接密码。请使用 HTTPS，尤其当访问网页的网络不完全可信时。
- 用户查看 Windows 远程信息或点击 Ubuntu 远程连接时，服务器会在项目目录下的 `logs/remote-control-YYYY-MM-DD.log` 记录时间、用户、设备、操作类型和来源地址。每日一个 JSON Lines 日志文件，超过 7 天自动清理；日志只代表网页查看/发起了远程操作，不代表机器人端 RDP 实际连接成功或已断开。
- 网页服务器只负责共享机器人地址和用户名，不代理远程桌面画面；RDP 网络连接由运行 Remmina 或 Windows 远程桌面的电脑直接发起。

## 数据与安全

- 机器人清单保存在 `DATA_DIR/robots.json`。
- RDP 凭据保存在 `DATA_DIR/credentials/`。
- 普通用户账号哈希保存在 `DATA_DIR/users.json`；管理员账号密码保存在 `.env`，不要提交到版本库。
- 远程操作审计日志保存在项目下的 `logs/`，服务会自动创建该目录并仅保留最近 7 天的日志；日志中包含用户、设备地址和访问来源，应按敏感运维记录保护，不要公开分享。
- 删除或清空 `DATA_DIR` 会删除设备清单和凭据。
- 不使用 HTTPS 时不要暴露到公网。
- 对跨电脑访问，建议先配置 HTTPS，避免连接凭据在不可信局域网中以明文传输。

## 本地账号修改示例

```dotenv
APP_USERNAME=admin
APP_PASSWORD=在服务器上单独生成的随机强密码至少16个字符
```

修改后重启 `npm start`。
