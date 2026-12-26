# SillyTavern Idle Monitor

一套配合使用的 **SillyTavern 前端插件（UI Extension） + 后端插件（Server Plugin）**，用于监测用户是否在酒馆页面台前活跃，并将最新的 10 位秒级 Unix 时间戳写入服务器本地文件 `/tmp/st_last_active`，供外部脚本读取判断。

## 工作机制

1. **输出文件**：`/tmp/st_last_active`（可通过环境变量 `ST_LAST_ACTIVE_FILE` 覆盖路径）。
2. **文件格式**：仅包含当前 10 位纯数字秒级时间戳（如 `1735210000`），**无换行、无追加、非 JSON**，使用临时文件 + `rename` 原子覆盖，防止外部脚本读到空文件或半截内容。
3. **更新时机**：
   - **酒馆/插件刚启动时**：后端插件立刻写入一次当前时间戳，防止机器刚开机、用户尚未打开网页时被外部脚本误判为长时间无活动。
   - **用户在台前活跃时**：前端插件监听屏幕/输入交互（`pointerdown`、`pointermove`、`keydown`、`wheel`、`scroll`、`touchstart`、`click`）以及酒馆核心事件（发送消息、切换聊天、正在生成回复等）。只要页面处于前台可见（`!document.hidden`）且近 60 秒内有活动，就会每 30 秒发送一次心跳到 `POST /api/plugins/idle-monitor/heartbeat`，后端收到后立刻覆盖写入最新时间戳。
   - **无活动时**：如果用户挂机超过 60 秒、切走标签页/息屏或关闭网页，前端立刻停止发送心跳，后端不再触碰 `/tmp/st_last_active`。

## 目录结构

```text
sillytavern-idle-monitor/
├── server-plugin/          # SillyTavern 后端插件 (Server Plugin)
│   ├── index.js
│   └── package.json
├── ui-extension/           # SillyTavern 前端插件 (UI Extension)
│   ├── index.js
│   └── manifest.json
└── test/                   # 单元测试
    ├── server-plugin.test.js
    └── ui-extension.test.mjs
```

## 安装步骤

假设你的 SillyTavern 安装目录为 `/path/to/SillyTavern`，本仓库克隆在 `/path/to/sillytavern-idle-monitor`：

### 1. 开启 SillyTavern 后端插件支持

编辑 SillyTavern 根目录的 `config.yaml`，确保开启：

```yaml
enableServerPlugins: true
```

### 2. 安装后端插件（Server Plugin）

将 `server-plugin` 复制或软链接到 SillyTavern 的 `plugins/idle-monitor`：

```bash
ln -s /path/to/sillytavern-idle-monitor/server-plugin /path/to/SillyTavern/plugins/idle-monitor
# 或者直接复制：
# cp -r /path/to/sillytavern-idle-monitor/server-plugin /path/to/SillyTavern/plugins/idle-monitor
```

### 3. 安装前端插件（UI Extension）

将 `ui-extension` 复制或软链接到 SillyTavern 的第三方扩展目录（所有用户生效）：

```bash
ln -s /path/to/sillytavern-idle-monitor/ui-extension /path/to/SillyTavern/public/scripts/extensions/third-party/idle-monitor
# 或者直接复制：
# cp -r /path/to/sillytavern-idle-monitor/ui-extension /path/to/SillyTavern/public/scripts/extensions/third-party/idle-monitor
```

### 4. 重启 SillyTavern 并验证

重启 SillyTavern 后：

1. 启动日志中应出现：
   ```text
   [idle-monitor] Initialized. Wrote startup timestamp 17xxxxxxxx to /tmp/st_last_active
   ```
2. 检查文件内容：
   ```bash
   cat /tmp/st_last_active && echo ""
   wc -c /tmp/st_last_active   # 应为 10 字节（无换行）
   ```
3. 打开酒馆页面并操作，观察 `/tmp/st_last_active` 中的时间戳更新；切走标签页或挂机超过 1 分钟后，时间戳将不再变化。

## 外部脚本读取示例（Bash）

```bash
#!/usr/bin/env bash
FILE="/tmp/st_last_active"
if [[ -f "$FILE" ]]; then
    LAST_ACTIVE=$(cat "$FILE")
    NOW=$(date +%s)
    IDLE_SECONDS=$((NOW - LAST_ACTIVE))
    echo "已无活动 ${IDLE_SECONDS} 秒"
fi
```

## 运行测试

```bash
node --test test/*.test.*
```
