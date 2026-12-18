const vscode = require('vscode');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const languages = [
  { id: 'java', label: 'Java / Kotlin / Gradle / Maven', patterns: ['**/{build.gradle,build.gradle.kts,settings.gradle,settings.gradle.kts,pom.xml,*.java,*.kt,*.kts}'] },
  { id: 'cpp', label: 'C / C++', patterns: ['**/{CMakeLists.txt,Makefile,compile_commands.json,*.c,*.cc,*.cpp,*.cxx,*.h,*.hpp,*.hxx}'] },
  { id: 'python', label: 'Python', patterns: ['**/{pyproject.toml,requirements.txt,*.py}'] },
  { id: 'go', label: 'Go', patterns: ['**/{go.mod,*.go}'] },
  { id: 'node', label: 'Node.js / JavaScript / TypeScript', patterns: ['**/{package.json,package-lock.json,yarn.lock,pnpm-lock.yaml,*.js,*.mjs,*.cjs,*.ts,*.tsx}'] },
  { id: 'rust', label: 'Rust', patterns: ['**/{Cargo.toml,rust-toolchain,rust-toolchain.toml,*.rs}'] },
  { id: 'dotnet', label: '.NET / C# / F#', patterns: ['**/{global.json,*.sln,*.slnx,*.csproj,*.fsproj,*.vbproj}'] },
  { id: 'php', label: 'PHP', patterns: ['**/{composer.json,*.php}'] },
  { id: 'ruby', label: 'Ruby', patterns: ['**/{Gemfile,*.gemspec,*.rb}'] }
];

const ignored = '**/{.git,node_modules,build,out,dist,target,.gradle,.venv,venv,vendor}/**';
const watcherPattern = '**/{build.gradle,build.gradle.kts,settings.gradle,settings.gradle.kts,pom.xml,CMakeLists.txt,Makefile,compile_commands.json,pyproject.toml,requirements.txt,go.mod,package.json,package-lock.json,yarn.lock,pnpm-lock.yaml,Cargo.toml,rust-toolchain,rust-toolchain.toml,global.json,*.sln,*.slnx,*.csproj,*.fsproj,*.vbproj,composer.json,Gemfile,*.gemspec,*.java,*.kt,*.kts,*.c,*.cc,*.cpp,*.cxx,*.h,*.hpp,*.hxx,*.py,*.go,*.js,*.mjs,*.cjs,*.ts,*.tsx,*.rs,*.php,*.rb}';
const statePrefix = 'workspaceToolchainSelector.seen.';
const pendingPrompts = new Set();
const diskScanSkippedNames = new Set([
  '$recycle.bin',
  'system volume information',
  'windows',
  'recovery',
  'winsxs',
  'windowsapps',
  'node_modules',
  '.git',
  'target',
  'vendor',
  'build',
  'dist',
  'out',
  'temp',
  'tmp',
  'package cache'
]);

function configurationTarget() {
  return vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 1
    ? vscode.ConfigurationTarget.WorkspaceFolder
    : vscode.ConfigurationTarget.Workspace;
}

function run(executable, args) {
  try {
    const result = spawnSync(executable, args, { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: 'pipe' });
    return `${result.stdout || ''}\n${result.stderr || ''}`;
  } catch {
    return '';
  }
}

function isFile(value) {
  try {
    return fs.statSync(value).isFile();
  } catch {
    return false;
  }
}

function uniquePaths(paths) {
  const found = new Map();
  for (const value of paths) {
    if (typeof value !== 'string' || value.length === 0) continue;
    const resolved = path.resolve(value.replace(/^"|"$/g, ''));
    if (fs.existsSync(resolved)) found.set(resolved.toLowerCase(), resolved);
  }
  return [...found.values()];
}

function pathEntries() {
  return (process.env.PATH || '').split(path.delimiter).filter(Boolean);
}

function executableIn(directory, names) {
  for (const name of names) {
    const candidate = path.join(directory, name);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}

function addChildDirectories(root, candidates, depth = 1) {
  if (!fs.existsSync(root)) return;
  let children;
  try {
    children = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const child of children) {
    if (!child.isDirectory()) continue;
    const childPath = path.join(root, child.name);
    candidates.push(childPath);
    if (depth > 1) addChildDirectories(childPath, candidates, depth - 1);
  }
}

function javaHomeFrom(value) {
  if (!value) return undefined;
  let resolved = path.resolve(value);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
    if (/^javaw?\.exe?$/i.test(path.basename(resolved)) || /^java$/i.test(path.basename(resolved))) {
      resolved = path.dirname(path.dirname(resolved));
    } else {
      return undefined;
    }
  }
  if (path.basename(resolved).toLowerCase() === 'bin') resolved = path.dirname(resolved);
  if (fs.existsSync(path.join(resolved, 'Contents', 'Home'))) resolved = path.join(resolved, 'Contents', 'Home');
  return resolved;
}

function inspectJdk(home) {
  const javaName = process.platform === 'win32' ? 'java.exe' : 'java';
  const javacName = process.platform === 'win32' ? 'javac.exe' : 'javac';
  const javaPath = path.join(home, 'bin', javaName);
  const javacPath = path.join(home, 'bin', javacName);
  if (!fs.existsSync(javaPath) || !fs.existsSync(javacPath)) return undefined;
  const output = run(javaPath, ['-version']);
  const version = output.match(/version\s+"(?:1\.)?(\d+)/i) || output.match(/openjdk\s+(\d+)/i);
  if (!version) return undefined;
  const major = Number(version[1]);
  return { home, major, javaPath, label: `JDK ${major}  ${home}` };
}

function discoverJdks(folder) {
  const homes = [];
  const scoped = vscode.workspace.getConfiguration(undefined, folder.uri);
  homes.push(process.env.JAVA_HOME);
  homes.push(scoped.get('java.import.gradle.java.home'));
  for (const runtime of scoped.get('java.configuration.runtimes', [])) homes.push(runtime.path);
  for (const entry of pathEntries()) {
    const executable = executableIn(entry, process.platform === 'win32' ? ['java.exe'] : ['java']);
    if (executable) homes.push(javaHomeFrom(executable));
  }

  const roots = process.platform === 'win32'
    ? [
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Java'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Eclipse Adoptium'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'graalvm-jdk'),
        path.join(os.homedir(), '.jdks'),
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Eclipse Adoptium')
      ]
    : process.platform === 'darwin'
      ? ['/Library/Java/JavaVirtualMachines', path.join(os.homedir(), '.jdks')]
      : ['/usr/lib/jvm', path.join(os.homedir(), '.jdks')];

  const scanned = [];
  for (const root of roots) addChildDirectories(root, scanned, 2);
  for (const candidate of scanned) homes.push(javaHomeFrom(candidate));

  const found = new Map();
  for (const home of uniquePaths(homes.map(javaHomeFrom))) {
    const jdk = inspectJdk(home);
    if (jdk) found.set(jdk.home.toLowerCase(), jdk);
  }
  return [...found.values()].sort((a, b) => a.major - b.major || a.home.localeCompare(b.home));
}

function localDiskRoots() {
  if (process.platform === 'win32') {
    const roots = [];
    for (let letter = 67; letter <= 90; letter++) {
      const root = `${String.fromCharCode(letter)}:\\`;
      if (fs.existsSync(root)) roots.push(root);
    }
    return roots;
  }
  return ['/'];
}

async function findJdksInRoots(roots, progress, token) {
  const found = new Map();
  const pending = [...roots];
  let scannedDirectories = 0;
  progress.report({ message: '正在搜索本机磁盘中的 Java 编译器' });

  while (pending.length && !token.isCancellationRequested) {
    const current = pending.pop();
    let entries;
    try {
      entries = await fs.promises.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }

    scannedDirectories++;
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const childPath = path.join(current, entry.name);
      const lowerName = entry.name.toLowerCase();
      if (lowerName === 'bin') {
        const jdk = inspectJdk(current);
        if (jdk) found.set(jdk.home.toLowerCase(), jdk);
        continue;
      }
      if (diskScanSkippedNames.has(lowerName)) continue;
      if (process.platform !== 'win32' && ['proc', 'sys', 'dev', 'run'].includes(lowerName)) continue;
      pending.push(childPath);
    }

    if (scannedDirectories % 200 === 0) {
      progress.report({ message: `已检查 ${scannedDirectories} 个目录 找到 ${found.size} 个 JDK` });
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  const jdks = [...found.values()].sort((a, b) => a.major - b.major || a.home.localeCompare(b.home));
  return { jdks, scannedDirectories, cancelled: token.isCancellationRequested };
}

async function scanDisksForJdks() {
  const roots = localDiskRoots();
  if (!roots.length) return [];

  return vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification,
    title: '正在扫描磁盘查找 JDK',
    cancellable: true
  }, async (progress, token) => {
    const result = await findJdksInRoots(roots, progress, token);
    if (result.cancelled) {
      void vscode.window.showInformationMessage(`磁盘扫描已取消 已找到 ${result.jdks.length} 个 JDK`);
    } else {
      void vscode.window.showInformationMessage(`磁盘扫描完成 共检查 ${result.scannedDirectories} 个目录 找到 ${result.jdks.length} 个 JDK`);
    }
    return result.jdks;
  });
}

async function browseForFile(title, filters) {
  const selected = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: false, title, filters });
  return selected && selected[0] ? selected[0].fsPath : undefined;
}

async function chooseCandidate(title, candidates, labelOf, browseLabel, browse, extraItems = []) {
  const items = candidates.map((candidate) => ({ ...labelOf(candidate), candidate }));
  if (browse) items.push({ label: browseLabel, browse: true });
  items.push(...extraItems);
  if (items.length === 0) return undefined;
  const selected = await vscode.window.showQuickPick(items, { title, placeHolder: '选择要用于此工作区的工具链' });
  if (!selected) return undefined;
  if (selected.action) return selected.action();
  return selected.browse ? browse() : selected.candidate;
}

async function configureJava(folder) {
  let jdks = discoverJdks(folder);
  let selected;
  while (!selected) {
    const result = await chooseCandidate(
      '选择 Gradle 使用的 JDK',
      jdks.filter((jdk) => jdk.major >= 17),
      (jdk) => ({ label: `${jdk.major === 17 ? '$(star-full) ' : ''}JDK ${jdk.major}`, description: jdk.home, detail: jdk.major === 17 ? 'Gradle 9 推荐从 Java 17 起选择' : undefined }),
      '$(folder-opened) 浏览 JDK 目录',
      async () => {
        const folders = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, title: '选择 JDK 安装目录' });
        if (!folders || !folders[0]) return undefined;
        const jdk = inspectJdk(javaHomeFrom(folders[0].fsPath));
        if (!jdk || jdk.major < 17) {
          void vscode.window.showErrorMessage('此 Gradle 项目需要 Java 17 或更高版本作为 Gradle 运行时');
          return undefined;
        }
        return jdk;
      },
      [{ label: '$(search) 扫描本机所有磁盘查找其他 JDK', action: scanDisksForJdks }]
    );
    if (!result) return;
    if (Array.isArray(result)) {
      const merged = new Map([...jdks, ...result].map((jdk) => [jdk.home.toLowerCase(), jdk]));
      jdks = [...merged.values()];
      continue;
    }
    selected = result;
  }
  if (!selected) return;

  const config = vscode.workspace.getConfiguration('java.configuration', folder.uri);
  const runtimes = config.get('runtimes', []);
  const mappings = new Map(runtimes.map((runtime) => [runtime.name, { ...runtime, default: false }]));
  for (const jdk of [...jdks, selected]) {
    const name = jdk.major === 8 ? 'JavaSE-1.8' : `JavaSE-${jdk.major}`;
    const previous = mappings.get(name) || {};
    mappings.set(name, { ...previous, name, path: jdk.home, default: false });
  }
  const selectedName = selected.major === 8 ? 'JavaSE-1.8' : `JavaSE-${selected.major}`;
  mappings.set(selectedName, { ...mappings.get(selectedName), default: true });

  const target = configurationTarget();
  await config.update('runtimes', [...mappings.values()], target);
  await vscode.workspace.getConfiguration('java.import.gradle', folder.uri).update('java.home', selected.home, target);
  void vscode.window.showInformationMessage(`Gradle 工作区运行时已设为 JDK ${selected.major}`);
}

function discoverExecutables(names, configuredPaths = [], extraDirectories = []) {
  const candidates = [...configuredPaths];
  for (const entry of [...pathEntries(), ...extraDirectories]) {
    const executable = executableIn(entry, names);
    if (executable) candidates.push(executable);
  }
  return uniquePaths(candidates).map((executable) => ({ executable, label: path.basename(executable), directory: path.dirname(executable) }));
}

function terminalEnvironmentConfig(folder) {
  const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'osx' : 'linux';
  return vscode.workspace.getConfiguration(`terminal.integrated.env.${platform}`, folder.uri);
}

async function prependTerminalPath(folder, directory) {
  const config = terminalEnvironmentConfig(folder);
  const key = process.platform === 'win32' ? 'PATH' : 'PATH';
  const existing = config.get(key, '');
  const inherited = '${env:PATH}';
  const priorEntries = existing.split(path.delimiter).filter((entry) => entry && entry !== inherited && entry !== directory);
  const value = [directory, ...priorEntries, inherited].join(path.delimiter);
  await config.update(key, value, configurationTarget());
}

function nodeSearchDirectories() {
  const roots = [
    process.env.NVM_HOME,
    process.env.NVM_SYMLINK,
    path.join(os.homedir(), '.nvm', 'versions', 'node'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs')
  ].filter(Boolean);
  const directories = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    directories.push(root);
    let children = [];
    try {
      children = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of children) {
      if (!child.isDirectory()) continue;
      if (/^(node[-_]|v?\d)/i.test(child.name) || root.toLowerCase().includes(`${path.sep}versions${path.sep}node`)) {
        const childPath = path.join(root, child.name);
        directories.push(childPath, path.join(childPath, 'bin'));
      }
    }
  }
  return directories;
}

async function configureNode(folder) {
  const names = process.platform === 'win32' ? ['node.exe'] : ['node'];
  const candidates = discoverExecutables(names, [], nodeSearchDirectories())
    .filter((candidate) => /^v?\d+\.\d+/.test(run(candidate.executable, ['--version']).trim()));
  const selected = await chooseCandidate(
    '选择 Node.js 运行时',
    candidates,
    (candidate) => ({ label: run(candidate.executable, ['--version']).trim(), description: candidate.executable }),
    '$(file) 浏览 Node.js 可执行文件',
    () => browseForFile('选择 Node.js 可执行文件', process.platform === 'win32' ? { Executables: ['exe'] } : { All: ['*'] })
  );
  if (!selected) return;
  const executable = typeof selected === 'string' ? selected : selected.executable;
  if (!/^v?\d+\.\d+/.test(run(executable, ['--version']).trim())) {
    void vscode.window.showErrorMessage('所选文件不是有效的 Node.js 运行时');
    return;
  }
  await prependTerminalPath(folder, path.dirname(executable));
  void vscode.window.showInformationMessage(`工作区终端 Node.js 已设为 ${executable}`);
}

function discoverRustToolchains() {
  const rustupName = process.platform === 'win32' ? 'rustup.exe' : 'rustup';
  const rustup = discoverExecutables([rustupName], [], [path.join(os.homedir(), '.cargo', 'bin')])[0];
  if (!rustup) return [];
  return run(rustup.executable, ['toolchain', 'list'])
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/)[0])
    .filter(Boolean)
    .map((channel) => ({ channel, label: channel }));
}

async function exists(uri) {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

async function configureRust(folder) {
  const selected = await chooseCandidate(
    '选择 Rust 工具链',
    discoverRustToolchains(),
    (candidate) => ({ label: candidate.label }),
    undefined,
    undefined
  );
  if (!selected) {
    void vscode.window.showWarningMessage('未发现 rustup 工具链 请先安装 Rust 工具链');
    return;
  }

  const tomlUri = vscode.Uri.joinPath(folder.uri, 'rust-toolchain.toml');
  const legacyUri = vscode.Uri.joinPath(folder.uri, 'rust-toolchain');
  const hasToml = await exists(tomlUri);
  const hasLegacy = await exists(legacyUri);
  const targetUri = hasToml ? tomlUri : hasLegacy ? legacyUri : tomlUri;
  const action = await vscode.window.showWarningMessage(
    hasToml || hasLegacy
      ? `将更新 Rust 锁定文件中的工具链版本为 ${selected.channel}`
      : `将在项目根目录创建 rust-toolchain.toml 并锁定 ${selected.channel}`,
    hasToml || hasLegacy ? '更新工具链' : '创建文件'
  );
  if (action !== (hasToml || hasLegacy ? '更新工具链' : '创建文件')) return;

  const channelLine = `channel = ${JSON.stringify(selected.channel)}`;
  let contents;
  if (hasToml) {
    contents = Buffer.from(await vscode.workspace.fs.readFile(tomlUri)).toString('utf8');
    if (/^\s*channel\s*=.*$/m.test(contents)) {
      contents = contents.replace(/^\s*channel\s*=.*$/m, channelLine);
    } else if (/^\s*\[toolchain\]\s*$/m.test(contents)) {
      contents = contents.replace(/^\s*\[toolchain\]\s*$/m, (section) => `${section}\n${channelLine}`);
    } else {
      contents = `${contents.trimEnd()}\n\n[toolchain]\n${channelLine}\n`;
    }
  } else if (hasLegacy) {
    const previous = Buffer.from(await vscode.workspace.fs.readFile(legacyUri)).toString('utf8');
    const lines = previous.split(/\r?\n/);
    const firstLine = lines.findIndex((line) => line.trim().length > 0);
    if (firstLine < 0) lines.push(selected.channel);
    else lines[firstLine] = selected.channel;
    contents = lines.join('\n');
  } else {
    contents = `[toolchain]\n${channelLine}\n`;
  }
  await vscode.workspace.fs.writeFile(targetUri, Buffer.from(contents, 'utf8'));
  void vscode.window.showInformationMessage(`Rust 工作区工具链已锁定为 ${selected.channel}`);
}

function discoverDotnet(folder) {
  const dotnetName = process.platform === 'win32' ? 'dotnet.exe' : 'dotnet';
  const roots = [process.env.DOTNET_ROOT, process.env.DOTNET_ROOT_X64, path.join(process.env.ProgramFiles || 'C:\\Program Files', 'dotnet')]
    .filter(Boolean);
  const configured = roots.map((root) => path.join(root, dotnetName));
  const candidates = discoverExecutables([dotnetName], configured);
  const found = new Map();
  for (const candidate of candidates) {
    const output = run(candidate.executable, ['--list-sdks']);
    for (const line of output.split(/\r?\n/)) {
      const match = line.match(/^([^\s]+)\s+\[(.+)\]$/);
      if (match) found.set(`${match[1]}|${match[2]}`, { version: match[1], sdkRoot: match[2], executable: candidate.executable, label: `.NET SDK ${match[1]}`, description: match[2] });
    }
  }
  const configuredVersion = vscode.workspace.getConfiguration('dotnet', folder.uri).get('sdkVersion');
  return [...found.values()].sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))
    .map((candidate) => ({ ...candidate, detail: candidate.version === configuredVersion ? '当前工作区设置' : undefined }));
}

async function configureDotnet(folder) {
  const selected = await chooseCandidate(
    '选择 .NET SDK',
    discoverDotnet(folder),
    (candidate) => ({ label: candidate.label, description: candidate.description, detail: candidate.detail }),
    undefined,
    undefined
  );
  if (!selected) {
    void vscode.window.showWarningMessage('未发现可用的 .NET SDK');
    return;
  }

  const globalUri = vscode.Uri.joinPath(folder.uri, 'global.json');
  let document = {};
  if (await exists(globalUri)) {
    try {
      document = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(globalUri)).toString('utf8'));
    } catch {
      void vscode.window.showErrorMessage('现有 global.json 无法解析 插件没有修改它');
      return;
    }
  }
  const action = await vscode.window.showWarningMessage(
    `将在项目根目录写入 global.json 并选择 .NET SDK ${selected.version}`,
    '写入文件'
  );
  if (action !== '写入文件') return;
  document.sdk = { ...(document.sdk || {}), version: selected.version };
  await vscode.workspace.fs.writeFile(globalUri, Buffer.from(`${JSON.stringify(document, null, 2)}\n`, 'utf8'));
  void vscode.window.showInformationMessage(`.NET 工作区 SDK 已锁定为 ${selected.version}`);
}

async function configurePhp(folder) {
  const current = vscode.workspace.getConfiguration('php', folder.uri).get('validate.executablePath');
  const names = process.platform === 'win32' ? ['php.exe'] : ['php'];
  const selected = await chooseCandidate(
    '选择 PHP 可执行文件',
    discoverExecutables(names, [current]).filter((candidate) => /php/i.test(run(candidate.executable, ['-v']))),
    (candidate) => ({ label: path.basename(candidate.executable), description: candidate.executable, detail: run(candidate.executable, ['-v']).trim().split(/\r?\n/)[0] }),
    '$(file) 浏览 PHP 可执行文件',
    () => browseForFile('选择 PHP 可执行文件', process.platform === 'win32' ? { Executables: ['exe'] } : { All: ['*'] })
  );
  if (!selected) return;
  const executable = typeof selected === 'string' ? selected : selected.executable;
  if (!/php/i.test(run(executable, ['-v']))) {
    void vscode.window.showErrorMessage('所选文件不是有效的 PHP 可执行文件');
    return;
  }
  await vscode.workspace.getConfiguration('php', folder.uri).update('validate.executablePath', executable, configurationTarget());
  await prependTerminalPath(folder, path.dirname(executable));
  void vscode.window.showInformationMessage(`PHP 工作区可执行文件已设为 ${executable}`);
}

async function configureRuby(folder) {
  const names = process.platform === 'win32' ? ['ruby.exe'] : ['ruby'];
  const selected = await chooseCandidate(
    '选择 Ruby 运行时',
    discoverExecutables(names).filter((candidate) => /ruby/i.test(run(candidate.executable, ['--version']))),
    (candidate) => ({ label: path.basename(candidate.executable), description: candidate.executable, detail: run(candidate.executable, ['--version']).trim() }),
    '$(file) 浏览 Ruby 可执行文件',
    () => browseForFile('选择 Ruby 可执行文件', process.platform === 'win32' ? { Executables: ['exe'] } : { All: ['*'] })
  );
  if (!selected) return;
  const executable = typeof selected === 'string' ? selected : selected.executable;
  if (!/ruby/i.test(run(executable, ['--version']))) {
    void vscode.window.showErrorMessage('所选文件不是有效的 Ruby 运行时');
    return;
  }
  await prependTerminalPath(folder, path.dirname(executable));
  void vscode.window.showInformationMessage(`工作区终端 Ruby 已设为 ${executable}`);
}

async function configureCpp(folder) {
  const config = vscode.workspace.getConfiguration('C_Cpp.default', folder.uri);
  const candidates = discoverExecutables(
    process.platform === 'win32' ? ['g++.exe', 'clang++.exe', 'cl.exe'] : process.platform === 'darwin' ? ['clang++', 'g++'] : ['g++', 'clang++'],
    [config.get('compilerPath')]
  );
  const selected = await chooseCandidate(
    '选择 C / C++ 编译器',
    candidates,
    (candidate) => ({ label: candidate.label, description: candidate.executable, detail: run(candidate.executable, ['--version']).trim().split(/\r?\n/)[0] }),
    '$(file) 浏览编译器',
    () => browseForFile('选择 C / C++ 编译器', process.platform === 'win32' ? { Executables: ['exe'] } : { All: ['*'] })
  );
  if (!selected) return;
  const executable = typeof selected === 'string' ? selected : selected.executable;
  if (!isFile(executable)) {
    void vscode.window.showErrorMessage('所选文件不是有效的 C / C++ 编译器');
    return;
  }
  const basename = path.basename(executable).toLowerCase();
  const family = basename === 'cl.exe' || basename === 'cl' ? 'msvc' : basename.includes('clang') ? 'clang' : 'gcc';
  const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
  const target = configurationTarget();
  await config.update('compilerPath', executable, target);
  await config.update('intelliSenseMode', `${platform}-${family}-x64`, target);
  void vscode.window.showInformationMessage(`C / C++ 工作区编译器已设为 ${executable}`);
}

function discoverPython(folder) {
  const configured = vscode.workspace.getConfiguration('python', folder.uri).get('defaultInterpreterPath');
  const names = process.platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python3', 'python'];
  return discoverExecutables(names, [configured]).filter((candidate) => /python/i.test(path.basename(candidate.executable)) && /python/i.test(run(candidate.executable, ['--version'])));
}

async function configurePython(folder) {
  const selected = await chooseCandidate(
    '选择 Python 解释器',
    discoverPython(folder),
    (candidate) => ({ label: candidate.label, description: candidate.executable, detail: run(candidate.executable, ['--version']).trim() }),
    '$(file) 浏览 Python 解释器',
    () => browseForFile('选择 Python 解释器', process.platform === 'win32' ? { Executables: ['exe'] } : { All: ['*'] })
  );
  if (!selected) return;
  const executable = typeof selected === 'string' ? selected : selected.executable;
  if (!/python/i.test(run(executable, ['--version']))) {
    void vscode.window.showErrorMessage('所选文件不是有效的 Python 解释器');
    return;
  }
  await vscode.workspace.getConfiguration('python', folder.uri).update('defaultInterpreterPath', executable, configurationTarget());
  void vscode.window.showInformationMessage(`Python 工作区解释器已设为 ${executable}`);
}

function discoverGo(folder) {
  const configured = vscode.workspace.getConfiguration('go', folder.uri).get('goroot');
  const paths = [configured, process.env.GOROOT];
  const names = process.platform === 'win32' ? ['go.exe'] : ['go'];
  for (const candidate of discoverExecutables(names)) {
    const output = run(candidate.executable, ['env', 'GOROOT']).trim();
    if (output) paths.push(output);
  }
  return uniquePaths(paths).map((goroot) => ({ goroot, label: `Go  ${goroot}` }));
}

async function configureGo(folder) {
  const selected = await chooseCandidate(
    '选择 Go 安装目录',
    discoverGo(folder),
    (candidate) => ({ label: candidate.label, description: candidate.goroot }),
    '$(folder-opened) 浏览 Go 安装目录',
    async () => {
      const folders = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, title: '选择 Go 安装目录' });
      return folders && folders[0] ? { goroot: folders[0].fsPath, label: folders[0].fsPath } : undefined;
    }
  );
  if (!selected) return;
  const goName = process.platform === 'win32' ? 'go.exe' : 'go';
  if (!fs.existsSync(path.join(selected.goroot, 'bin', goName))) {
    void vscode.window.showErrorMessage('所选目录不是有效的 Go 安装目录');
    return;
  }
  await vscode.workspace.getConfiguration('go', folder.uri).update('goroot', selected.goroot, configurationTarget());
  void vscode.window.showInformationMessage(`Go 工作区安装目录已设为 ${selected.goroot}`);
}

async function configureLanguage(folder, id) {
  if (id === 'java') return configureJava(folder);
  if (id === 'cpp') return configureCpp(folder);
  if (id === 'python') return configurePython(folder);
  if (id === 'go') return configureGo(folder);
  if (id === 'node') return configureNode(folder);
  if (id === 'rust') return configureRust(folder);
  if (id === 'dotnet') return configureDotnet(folder);
  if (id === 'php') return configurePhp(folder);
  if (id === 'ruby') return configureRuby(folder);
}

async function detectLanguages(folder) {
  const detected = [];
  for (const language of languages) {
    for (const pattern of language.patterns) {
      const matches = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, pattern), ignored, 1);
      if (matches.length) {
        detected.push(language);
        break;
      }
    }
  }
  return detected;
}

async function configureLanguages(folder, available) {
  const items = available.map((language) => ({ label: language.label, id: language.id }));
  const selected = await vscode.window.showQuickPick(items, { canPickMany: true, title: `配置 ${folder.name} 的工具链`, placeHolder: '可多选要设置的语言' });
  if (!selected) return;
  for (const language of selected) await configureLanguage(folder, language.id);
}

async function offerConfiguration(context, folder) {
  const detected = await detectLanguages(folder);
  if (!detected.length) return;
  const key = statePrefix + folder.uri.toString();
  if (pendingPrompts.has(key)) return;
  const seen = new Set(context.globalState.get(key, []));
  const fresh = detected.filter((language) => !seen.has(language.id));
  if (!fresh.length) return;

  pendingPrompts.add(key);
  try {
    const action = await vscode.window.showInformationMessage(
      `发现 ${folder.name} 中的 ${fresh.map((language) => language.label).join('、')} 项目`,
      '现在配置',
      '稍后'
    );
    for (const language of fresh) seen.add(language.id);
    await context.globalState.update(key, [...seen]);
    if (action === '现在配置') await configureLanguages(folder, fresh);
  } finally {
    pendingPrompts.delete(key);
  }
}

async function chooseFolder() {
  const folders = vscode.workspace.workspaceFolders || [];
  if (folders.length === 1) return folders[0];
  if (!folders.length) return undefined;
  const selected = await vscode.window.showQuickPick(folders.map((folder) => ({ label: folder.name, folder })), { title: '选择要配置的工作区' });
  return selected && selected.folder;
}

function activate(context) {
  const registerFolder = (folder) => {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, watcherPattern));
    watcher.onDidCreate(() => void offerConfiguration(context, folder));
    watcher.onDidChange(() => void offerConfiguration(context, folder));
    context.subscriptions.push(watcher);
    void offerConfiguration(context, folder);
  };

  for (const folder of vscode.workspace.workspaceFolders || []) registerFolder(folder);

  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders((event) => {
    for (const folder of event.added) registerFolder(folder);
  }));

  context.subscriptions.push(vscode.commands.registerCommand('workspaceToolchainSelector.configure', async () => {
    const folder = await chooseFolder();
    if (!folder) return;
    const detected = await detectLanguages(folder);
    await configureLanguages(folder, detected.length ? detected : languages);
  }));
}

function deactivate() {}

module.exports = { activate, deactivate, findJdksInRoots };
