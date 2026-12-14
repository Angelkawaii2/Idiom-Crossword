# 成语接龙 (Idiom Crossword)

一款专为移动端和老年用户设计的**护眼、高对比度、大字体**纵横成语填字游戏，内置 **7,208 条高频成语库**（含拼音与释义），支持离线游玩、PWA 安装、Docker 自托管（含免登录云端存档与游玩遥测）以及 Android 10+ 轻量级 WebView 热更新 APK。

## 界面预览

| 护眼主界面 | 判对变绿 / 错字可调 | 过关一键下一关 | 极简设置菜单 |
| :---: | :---: | :---: | :---: |
| <img src="docs/screenshots/01-main.png" width="200" alt="主界面" /> | <img src="docs/screenshots/02-gameplay-green-red.png" width="200" alt="判对与错字对调" /> | <img src="docs/screenshots/03-level-clear.png" width="200" alt="过关界面" /> | <img src="docs/screenshots/04-settings.png" width="200" alt="设置菜单" /> |

## 主要特性
- **适老化护眼界面**：青灰水墨棋盘 + 米黄固定字 + 高对比橙/黄光标框 + 底部不滚动全视窗待选字区 + 超大字体模式。
- **人性化判对与光标**：
  - 成语 4 字填满且全对变为翠绿并锁定；有误则错字标红且光标不移动，错字保留在候选区可直接点选对调。
  - 顺向填完当前成语，完成后自动切换至附近最接近完成的新成语开头首空。
- **动态无限关卡**：基于种子动态生成无限关卡，提供休闲 / 标准 / 挑战三种难度，支持高级设置自定义干扰字数、飞字速度、帮助填字数与冷却时间。
- **免登录云端备份与离线遥测**：设备自动生成 6 位备份码，本局进度实时保存；游玩遥测离线自动缓存、联网自动补传，并支持一键导出 JSON。
- **Android 10+ 热更新 APK**：内置离线成语库，启动时自动连接配置的后端服务器检测并增量拉取前端更新。

## 快速部署（Docker）

```bash
docker compose up -d --build
```

默认 HTTP 监听端口 `8088`；如需局域网 HTTPS，可将自签证书放入 `./certs/`（`chengyu-rootCA.crt`、`server.crt`、`server.key`）后启用 `443` 端口。

## 开源协议

本项目基于 **GNU General Public License v3.0 (GPL-3.0)** 开源，详见 [LICENSE](LICENSE)。
