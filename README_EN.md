<div align="center">

# ⚡ Apex SSH

**A clean, modern, cross-platform desktop SSH client**

SSH terminal · SFTP · Host monitoring · Encrypted backups and sync

[简体中文](README.md) | **English**

[![Release](https://img.shields.io/github/v/release/dunhanson/apex-ssh?style=for-the-badge&logo=github&label=Release)](https://github.com/dunhanson/apex-ssh/releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/dunhanson/apex-ssh/%E5%8F%91%E5%B8%83.yml?style=for-the-badge&logo=githubactions&logoColor=white&label=Build)](https://github.com/dunhanson/apex-ssh/actions/workflows/%E5%8F%91%E5%B8%83.yml)
[![License](https://img.shields.io/github/license/dunhanson/apex-ssh?style=for-the-badge&color=blue)](LICENSE)

![Windows](https://img.shields.io/badge/Windows-0078d4?style=flat-square&logo=windows&logoColor=white)
![Linux](https://img.shields.io/badge/Linux-fcc624?style=flat-square&logo=linux&logoColor=black)
![macOS](https://img.shields.io/badge/macOS-000000?style=flat-square&logo=apple&logoColor=white)
![简体中文 / English](https://img.shields.io/badge/%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87%20%2F%20English-follows%20system-5b5bd6?style=flat-square)

<img src="docs/images/软件界面-英文.png" alt="Apex SSH connection launcher" width="960">

</div>

## ✨ Features

<table>
  <tr>
    <td width="50%">
      <h3>🗂 Multi-Session Workspace</h3>
      Manage multiple SSH sessions in tabs, with split view, session duplication, and moving sessions to standalone windows.
    </td>
    <td width="50%">
      <h3>🖥 Full Terminal Experience</h3>
      ANSI colors, vim, arrow-key history, Tab completion, Home/End, text selection, and copy/paste.
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h3>📁 SFTP File Manager</h3>
      Remote panel and local/remote dual-pane modes with upload, download, drag &amp; drop, pause, resume, and conflict handling.
    </td>
    <td width="50%">
      <h3>🔗 Flexible Connection Management</h3>
      Password and private-key auth, host grouping and search, recent connections, and the option to prefill a new connection from a single <code>~/.ssh/config</code> entry.
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h3>🔐 Secure Credential Vault</h3>
      The system secure store encrypts vault passwords and private-key passphrases. The app restricts file permissions on managed private keys.
    </td>
    <td width="50%">
      <h3>📦 Backup and Restore</h3>
      Export a sanitized JSON backup or use a separate backup password to encrypt a full backup with login credentials. You can enter or generate that password.
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h3>🚀 Connection Launcher</h3>
      Search saved hosts, reopen recent connections, or enter <code>user@host</code> to prefill a new connection. Select SFTP to open the file panel after connecting.
    </td>
    <td width="50%">
      <h3>📊 Host Monitoring</h3>
      View recent CPU, memory, disk, and network activity on remote Linux hosts over the existing SSH connection, without a monitoring agent.
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h3>🔄 Cross-device Sync</h3>
      Sync hosts and linked credentials through a private GitHub repository or a PostgreSQL or MySQL database you manage. Apex SSH encrypts the sync data locally before uploading it.
    </td>
    <td width="50%">
      <h3>⬆️ App Updates</h3>
      The Windows installer edition checks for and downloads updates in the background. When the main window shows <strong>Update ready</strong>, you can read the full release notes in your interface language, defer the update, or restart to install it.
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h3>🔐 Host Trust and Authentication</h3>
      Review the SSH host fingerprint on first connection. Apex SSH stops the connection if a saved fingerprint changes. Supports server-driven keyboard-interactive authentication, including one-time codes.
    </td>
    <td width="50%">
      <h3>🔀 Jump Hosts and Tunnels</h3>
      Connect to a target through one or more jump hosts. Manage local, remote, and dynamic SOCKS5 port forwarding from the session.
    </td>
  </tr>
</table>

## 📥 Download

Get the latest version from [GitHub Releases](https://github.com/dunhanson/apex-ssh/releases/latest):

| Platform | Architecture | Format |
| --- | --- | --- |
| 🪟 Windows | x64 / arm64 | NSIS installer |
| 🐧 Linux | x64 / arm64 | `.deb` / `.rpm` |
| 🍎 macOS | x64 / Apple Silicon | DMG |

> [!NOTE]
> Public builds are not yet commercially code-signed; your OS may show a security prompt on first launch.

## Getting Started

1. Select `+` on the home screen and enter an address, port, username, and password or private key. Save the connection and connect.
2. Search for saved hosts on the home screen or manage them under **Connections**. Successful connections appear under **Recent**.
3. Select `sftp` before connecting or open the SFTP panel from the session bar to transfer files.
4. Open **Settings** to adjust the terminal, interface, monitoring, and transfer preferences or to manage backups and sync. Preferences save as you change them. The app saves sync connections after a successful connection test.

## Feature Limits and Data Protection

- Choose Light, Dark, or the system theme. The interface detects the system language by default, and you can choose Simplified Chinese or English manually. Host names, descriptions, custom groups, and credential names display as entered.
- SSH Config can prefill one connection at a time. Bulk import and ProxyJump are currently unsupported.
- Sanitized backups exclude login credentials. Full backups contain transferable credentials and require a separate backup password. Keep the backup file and password safe.
- The system secure store protects credentials in the vault. A password entered directly in a host configuration may still be stored in its local configuration file.
- Set up your own private GitHub repository or PostgreSQL or MySQL database for sync. Use the same backend and sync key on each device. Sync excludes app preferences, recent connections, transferred files, credentials without a linked host, and standalone group and sort settings.
- MySQL requires TLS and server certificate verification. PostgreSQL connections currently run without TLS. Encryption of the sync data does not protect the PostgreSQL connection or authentication traffic. A lost sync key cannot be recovered. Replacing it affects other devices. Local records kept after clearing cloud data may upload again.
- The installed Windows app applies downloaded updates when you quit normally. You can also check or restart to install from **Settings → About**. Before an immediate restart, the app reports affected SSH sessions and unfinished file transfers. For macOS and Linux, download new versions from Releases. Windows development builds can only check for updates.

## 🛠 Tech Overview

![Electron](https://img.shields.io/badge/Electron-191970?style=flat-square&logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-20232a?style=flat-square&logo=react&logoColor=61dafb)
![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?style=flat-square&logo=typescript&logoColor=white)
![xterm.js](https://img.shields.io/badge/xterm.js-000000?style=flat-square&logo=windowsterminal&logoColor=white)
![ssh2](https://img.shields.io/badge/ssh2-539e43?style=flat-square&logo=node.js&logoColor=white)

The main process owns SSH, SFTP, credentials, and local data; the renderer accesses them through a restricted IPC interface.

## 📖 Documentation

Documentation is currently available in Simplified Chinese:

- [Developer Guide](docs/开发指南.md)
- [Build & Release Guide](docs/发布指南.md)
- [Release Notes](docs/发布说明/README.md)
- [Contributing](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)

## 📄 License

This project is licensed under the [MIT License](LICENSE).
