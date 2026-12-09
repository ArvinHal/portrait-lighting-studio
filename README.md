# 映室 · 上镜工作台

上传人脸照片，选择定版，生成上镜效果。灯光调试支持 17 种预设、主光和补光及轮廓光的独立设置、双图对照、放大检查和 PNG 导出。工作台使用 Flask、Waitress、SQLite 和浏览器 WebGL2。

## 在线灯光体验

在浏览器里选择自己的定版或人像照片，就能试用灯位、颜色、强度、原图对照和 PNG 导出。照片在当前浏览器中处理，灯光方案可保存到该浏览器。第一次调光需要下载约 99 MB 的深度模型。 [打开灯光体验](https://arvinhal.github.io/portrait-lighting-studio/)

体验页使用与工作台相同的灯光渲染模块。可运行 `python build_demo.py preview` 生成静态站点，再用 `python -m http.server --directory preview 8000` 本机预览。

## 在自己的电脑运行

Windows 安装 Python 3.10 或更新版本后，双击 **启动上镜工作台.cmd**。首次运行会安装依赖、下载并校验约 99 MB 的深度模型，然后提示管理员指定账号和密码。打开工作台后用这套账号登录。

其他系统可以在 Python 虚拟环境中运行以下命令。

```sh
python -m pip install -r requirements.txt
python fetch_model.py
python access.py setup
python studio.py
```

默认网址为 <http://127.0.0.1:8765>。新安装从空素材库开始，在“定版素材库”导入自己的素材即可调灯。要启用生成队列，请在**运行服务的那台机器**安装支持图片生成的 Codex CLI，并以运行工作台的系统用户完成 `codex login`。在线生成使用该账号的额度。操作步骤见[使用说明](使用说明.md)。

## 指定账号登录

每个实例有一套管理员指定的账号。持有这套账密的人共享同一份素材、历史和生成额度。管理员可以运行 `python access.py setup` 更换账号或密码，再重启服务。程序使用 scrypt 保存密码摘要。启动时也可以通过服务端密钥配置传入 `STUDIO_USERNAME` 和 `STUDIO_PASSWORD_HASH`，后者可取自首次配置生成的私有 `access.json`。

登录校验覆盖页面、API、模型、图片、缩略图和下载。会话连续闲置 30 分钟或建立满 8 小时后需要重新登录，点击“退出登录”会立即撤销当前会话。15 分钟内单一来源最多尝试 8 次，全站最多累计 60 次失败尝试。公开的 `/api/health` 只提供应用名和版本。

## 独立服务器

部署一份共享工作台时，在服务器上完成上面的安装步骤，把 `STUDIO_DATA_DIR` 设置为持久化的私有目录，并在同一环境中配置账号、启动单个服务实例。生成所需的 Codex 在该服务器上单独授权。访问者只需要浏览器和工作台账密。

以服务器上的 Caddy 为例，将已解析到服务器的域名换入以下配置，Caddy 负责 HTTPS。Waitress 保持默认回环监听，公网只开放代理的 HTTPS 入口。

```caddyfile
studio.example.org {
    reverse_proxy 127.0.0.1:8765
}
```

设置 `STUDIO_PUBLIC_URL=https://studio.example.org` 并启动 `python studio.py`。公网模式要求 HTTPS 来源、匹配的 Host，并使用 Secure Cookie。托管容器可通过 `PORT` 和 `STUDIO_BIND` 指定上游端口和绑定地址，并将应用端口限制到可信代理所在的私有网络。反向代理须保留原始 Host。应用按直接连接来源限流，代理后的访客可能共用同一来源限额。

素材、图片、账号配置和会话保存在私有数据目录中。备份请涵盖整个数据目录并限制读取权限。公开仓库仅提供运行程序，发布仓库本身不会开通托管或同步素材。

## 许可

项目自有代码采用 [MIT 许可证](LICENSE)。第三方组件及模型适用其各自的许可，固定版本、来源和许可证位置见[上游组件清单](web/vendor/来源.md)。
