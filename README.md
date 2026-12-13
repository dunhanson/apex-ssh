<div align="center">

# ⚡ Apex SSH

**简洁、现代的跨平台桌面 SSH 客户端**

SSH 终端 · SFTP 传输 · 主机监控 · 加密备份与同步

**简体中文** | [English](README_EN.md)

[![Release](https://img.shields.io/github/v/release/dunhanson/apex-ssh?style=for-the-badge&logo=github&label=Release)](https://github.com/dunhanson/apex-ssh/releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/dunhanson/apex-ssh/%E5%8F%91%E5%B8%83.yml?style=for-the-badge&logo=githubactions&logoColor=white&label=Build)](https://github.com/dunhanson/apex-ssh/actions/workflows/%E5%8F%91%E5%B8%83.yml)
[![License](https://img.shields.io/github/license/dunhanson/apex-ssh?style=for-the-badge&color=blue)](LICENSE)

![Windows](https://img.shields.io/badge/Windows-0078d4?style=flat-square&logo=windows&logoColor=white)
![Linux](https://img.shields.io/badge/Linux-fcc624?style=flat-square&logo=linux&logoColor=black)
![macOS](https://img.shields.io/badge/macOS-000000?style=flat-square&logo=apple&logoColor=white)
![简体中文 / English](https://img.shields.io/badge/%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87%20%2F%20English-跟随系统-5b5bd6?style=flat-square)

<img src="docs/images/软件界面.png" alt="Apex SSH 首页连接启动器" width="960">

</div>

## ✨ 亮点功能

<table>
  <tr>
    <td width="50%">
      <h3>🗂 多会话工作区</h3>
      标签页同时管理多个 SSH 会话，支持左右分屏、会话复制和迁移到独立窗口。
    </td>
    <td width="50%">
      <h3>🖥 完整终端体验</h3>
      支持 ANSI 色彩、vim、方向键历史、Tab 补全、Home/End、文本选择以及复制粘贴。
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h3>📁 SFTP 文件管理</h3>
      远程面板与本地/远程双栏模式，支持上传、下载、拖拽、暂停、断点续传和冲突处理。
    </td>
    <td width="50%">
      <h3>🔗 灵活的连接管理</h3>
      密码与私钥认证、主机分组和搜索、最近连接；新建连接时可从 <code>~/.ssh/config</code> 选择单个条目预填。
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h3>🔐 安全凭证库</h3>
      凭证库密码和私钥口令使用系统安全存储加密；应用管理的私钥限制文件权限，界面仅获取凭证库中已保存条目的元数据。
    </td>
    <td width="50%">
      <h3>📦 备份恢复</h3>
      支持脱敏 JSON 配置备份，也可使用独立备份密码导出包含登录凭证的加密完整备份；密码可自定义或随机生成。
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h3>🚀 连接启动器</h3>
      首页可搜索已保存主机、打开最近连接或输入 <code>user@host</code> 预填连接配置；选择 SFTP 后，连接成功即打开文件面板。
    </td>
    <td width="50%">
      <h3>📊 主机监控</h3>
      通过现有 SSH 连接采集远程 Linux 主机的 CPU、内存、磁盘与网络指标，展示近期趋势，无需安装监控代理。
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h3>🔄 跨设备同步</h3>
      支持通过 GitHub 私有仓库、自有 PostgreSQL 或 MySQL 同步主机和关联凭证。同步数据在本机加密后上传。
    </td>
    <td width="50%">
      <h3>⬆️ 应用更新</h3>
      Windows 安装版定期在后台检查并下载更新。主窗口显示「更新就绪」后，可按当前界面语言查看完整说明、稍后处理或重启安装。
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h3>🔐 主机信任与认证</h3>
      首次连接时核对 SSH 主机指纹，检测到已保存的指纹发生变化时停止连接。支持服务器发起的键盘交互认证，包括一次性验证码。
    </td>
    <td width="50%">
      <h3>🔀 跳板机与隧道</h3>
      通过一级或多级跳板连接目标主机。在会话内管理本地、远程和动态 SOCKS5 端口转发。
    </td>
  </tr>
</table>

## 📥 下载

前往 [GitHub Releases](https://github.com/dunhanson/apex-ssh/releases/latest) 下载最新版本：

| 平台 | 架构 | 格式 |
| --- | --- | --- |
| 🪟 Windows | x64 / arm64 | NSIS 安装程序 |
| 🐧 Linux | x64 / arm64 | `.deb` / `.rpm` |
| 🍎 macOS | x64 / Apple Silicon | DMG |

> [!NOTE]
> 当前公开安装包尚未配置商业代码签名，首次运行时操作系统可能显示安全提示。

## 开始使用

1. 在首页点击 `+` 新建连接，填写地址、端口、用户名及密码或私钥。创建后保存配置并连接。
2. 已保存的主机可在首页搜索，或从“配置和连接”管理；成功连接后会进入最近使用列表。
3. 传输文件时，可在首页选择 `sftp` 后连接，或在会话信息栏打开 SFTP 面板。
4. 在“设置”中调整终端、界面、监控及传输偏好，或使用备份与同步。偏好修改即时保存。同步连接在测试成功后保存。

## 使用范围与数据保护

- 主题支持浅色、深色和跟随系统，默认跟随系统。界面语言默认自动检测，可手动切换简体中文或英文。主机名、备注、自定义分组和凭证名称按原文显示。
- SSH Config 当前用于选择单个条目预填，不支持批量导入或 ProxyJump 多跳连接。
- 脱敏备份不包含登录凭证；完整备份包含可迁移凭证，需要独立备份密码。请妥善保管备份文件和密码。
- 系统安全存储保护的是凭证库密码、已保存的私钥口令等数据；直接填写在主机配置中的密码仍可能保存在本地配置文件中。
- 同步需自行准备 GitHub 私有仓库、PostgreSQL 或 MySQL，并在各设备使用同一后端与同步密钥。应用偏好、最近连接、传输文件、未被主机引用的凭证，以及独立的分组和排序设置均不在同步范围内。
- MySQL 连接要求通过 TLS 验证服务端证书。PostgreSQL 连接当前未启用 TLS，同步数据的加密不保护数据库连接和认证流量。同步密钥无法找回，更换密钥会影响其他设备。「清空云端」后，保留的本地记录仍可能再次上传。
- Windows 安装版正常退出时会安装已下载的更新，也可在「设置 → 关于」手动检查或重启安装。主动重启前会提示受影响的 SSH 会话和未完成的传输。macOS 和 Linux 用户可从 Releases 下载新版。Windows 开发版仅支持手动检查。

## 🛠 技术概览

![Electron](https://img.shields.io/badge/Electron-191970?style=flat-square&logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-20232a?style=flat-square&logo=react&logoColor=61dafb)
![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?style=flat-square&logo=typescript&logoColor=white)
![xterm.js](https://img.shields.io/badge/xterm.js-000000?style=flat-square&logo=windowsterminal&logoColor=white)
![ssh2](https://img.shields.io/badge/ssh2-539e43?style=flat-square&logo=node.js&logoColor=white)

主进程负责 SSH、SFTP、凭证与本地数据，渲染进程通过受限 IPC 接口访问这些能力。

## 📖 文档

- [开发指南](docs/开发指南.md)
- [构建与发布指南](docs/发布指南.md)
- [版本发布说明](docs/发布说明/README.md)
- [参与贡献](CONTRIBUTING.md)
- [安全策略](SECURITY.md)

## 📄 许可证

本项目使用 [MIT License](LICENSE)。
