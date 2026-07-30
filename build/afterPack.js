// electron-builder afterPack 钩子：删掉用不到的 Chromium 语言包。
// Electron 默认带 ~50 个 locale pak（约 48MB），本应用 UI 只有中/英两种语言，
// 其余 pak 只影响 Chromium 内置界面（右键菜单、DevTools 等），删除后自动回落到 en-US。
// 注：build 配置里的 electronLanguages 在 Windows 上不裁剪 locales，所以在这里手工处理。

const fs = require('fs');
const path = require('path');

// 保留的 locale（不带 .pak 后缀）。en-US 必须保留作为回落。
const KEEP = new Set(['en-US', 'zh-CN']);

exports.default = async function afterPack(context) {
  const localesDir = path.join(context.appOutDir, 'locales');
  if (!fs.existsSync(localesDir)) return;

  let removed = 0;
  let freed = 0;
  for (const file of fs.readdirSync(localesDir)) {
    if (!file.endsWith('.pak')) continue;
    if (KEEP.has(path.basename(file, '.pak'))) continue;
    const full = path.join(localesDir, file);
    try {
      freed += fs.statSync(full).size;
      fs.unlinkSync(full);
      removed++;
    } catch (e) {
      console.warn(`  afterPack: 删除 ${file} 失败 - ${e.message}`);
    }
  }

  console.log(`  afterPack: 已移除 ${removed} 个语言包，释放 ${(freed / 1024 / 1024).toFixed(1)} MB`);
};
