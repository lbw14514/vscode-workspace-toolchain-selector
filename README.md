# 第一部分 普通使用者

Workspace Toolchain Selector 用来为 VS Code 工作区选择已安装的语言工具链

> 插件只配置工具链 不会下载或安装编译器和运行时

## 使用前必读

- 自动检测到项目文件后会询问是否配置 同一工作区的同一语言只自动询问一次
- 空目录没有项目标记时不会自动弹窗 可从命令面板手动配置
- Rust 使用 `rust-toolchain.toml` .NET 使用 `global.json` 写入或更新前会二次确认
- Node.js 和 Ruby 设置的是当前工作区集成终端 PATH
- Python PHP Go C++ Java 的语言服务设置需要对应的 VS Code 语言扩展

## 运行要求

- Visual Studio Code 1.90 或更高版本
- 对应语言的编译器或运行时已安装
- 对应语言扩展按需安装

## 功能总览

| 语言 | 配置内容 |
| --- | --- |
| Java 和 Kotlin | PATH 常见目录和可选本机磁盘扫描 JDK 并配置 Gradle JVM 与 Java runtime 映射 |
| C 和 C++ | 编译器路径与 IntelliSense 模式 |
| Python | 工作区解释器 |
| Go | GOROOT |
| Node.js JavaScript TypeScript | 集成终端 PATH |
| Rust | `rust-toolchain.toml` 工具链版本 |
| .NET C# F# | `global.json` SDK 版本 |
| PHP | PHP 验证器路径与集成终端 PATH |
| Ruby | 集成终端 PATH |

## 使用方法

1. 克隆仓库并在 VS Code 打开仓库根目录
2. 按 F5 启动 Extension Development Host
3. 在新窗口打开要配置的项目
4. 检测到支持的项目文件后选择「现在配置」并多选语言
5. 空项目可运行命令面板命令 `Toolchains: Configure Workspace Toolchains`

也可按 `Ctrl+Alt+Shift+T` 手动触发配置 macOS 使用 `Cmd+Alt+Shift+T`

多语言项目会同时列出检测到的语言 可一次多选 随后每种语言分别选择自己的工具链

Java 候选默认来自 PATH 和常见安装目录 也可在 JDK 选择列表中手动启动全磁盘扫描 扫描可取消且会跳过系统目录和常见依赖缓存

支持识别 `build.gradle` `pom.xml` `CMakeLists.txt` `pyproject.toml` `go.mod` `package.json` `Cargo.toml` `*.csproj` `composer.json` `Gemfile` 等文件

## 常见问题

Q 空项目没有弹窗

A 运行 `Toolchains: Configure Workspace Toolchains` 或先创建语言项目文件

Q 插件会自动安装 JDK 或编译器吗

A 不会 选择列表只包含已发现的工具链 也可浏览选择本机路径

Q Node.js 和 Ruby 会切换调试器运行时吗

A 不会 当前只调整该工作区新建集成终端的 PATH

## 速查表

| 操作 | 入口 |
| --- | --- |
| 开发测试 | 打开仓库后按 F5 |
| 配置当前项目 | 命令面板运行 `Toolchains: Configure Workspace Toolchains` |
| 快捷配置 | `Ctrl+Alt+Shift+T` macOS 为 `Cmd+Alt+Shift+T` |
| 首次自动配置 | 打开含受支持标记文件的项目并选择「现在配置」 |

# 第二部分 开发者

本项目使用 MIT 许可证 详见 `LICENSE`

## 核心数据结构

`languages` 保存语言标识 显示名和项目识别 glob

`configureLanguage` 将语言标识分发给独立配置处理器

## 机制与判定

扩展启动后扫描工作区文件监听后续新增文件

每个工作区按语言记录已提示状态避免重复打扰

工具链设置写入工作区级 VS Code 设置 Rust 和 .NET 使用项目标准锁定文件

## 完整对照表

| 语言 | 识别文件 | 写入位置 |
| --- | --- | --- |
| Java 和 Kotlin | Gradle Maven Java Kotlin 文件 | `.vscode/settings.json` |
| C 和 C++ | CMake Make 源码文件 | `.vscode/settings.json` |
| Python | pyproject requirements Python 文件 | `.vscode/settings.json` |
| Go | go.mod Go 文件 | `.vscode/settings.json` |
| Node.js | package 文件 JavaScript TypeScript 文件 | `.vscode/settings.json` 终端 PATH |
| Rust | Cargo 与 Rust 文件 | `rust-toolchain.toml` |
| .NET | solution project 与 global.json | `global.json` |
| PHP | composer 与 PHP 文件 | `.vscode/settings.json` 终端 PATH |
| Ruby | Gemfile gemspec 与 Ruby 文件 | `.vscode/settings.json` 终端 PATH |

## 设计结论

各语言工具链由各自扩展或标准文件管理 本插件负责检测 选择和写入对应配置 不尝试用单一设置覆盖所有语言

## 从源码运行

无需构建步骤 使用 VS Code 打开仓库根目录并按 F5

## 关键映射

| 命令或函数 | 用途 |
| --- | --- |
| `workspaceToolchainSelector.configure` | 手动配置工作区工具链 |
| `detectLanguages` | 检测当前工作区语言 |
| `configureLanguage` | 分发语言配置流程 |
| `configurationTarget` | 选择单根或多根工作区设置目标 |
