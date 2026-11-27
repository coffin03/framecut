/**
 * 打包收尾：把项目 logo 和版本信息写进 FrameCut.exe。
 *
 * electron-builder 默认用 rcedit 做这件事，但它要先解压 winCodeSign 包，
 * 该包里含 macOS 符号链接，在没开「开发者模式」的 Windows 上会因缺少权限失败；
 * 这里改用纯 JS 的 resedit 直接改 PE 资源，跨机器可复现。
 */
const path = require('node:path');
const fs = require('node:fs');

exports.default = async (context) => {
  if (context.electronPlatformName !== 'win32') return;

  const ResEdit = require('resedit');
  const exeName = `${context.packager.appInfo.productFilename}.exe`;
  const exePath = path.join(context.appOutDir, exeName);
  const iconPath = path.join(__dirname, 'build', 'icon.ico');
  if (!fs.existsSync(exePath) || !fs.existsSync(iconPath)) {
    console.warn('[afterPack] 跳过 exe 图标写入：缺少 exe 或 icon.ico');
    return;
  }

  const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);

  const iconIcons = ResEdit.Data.IconFile.from(fs.readFileSync(iconPath)).icons.map((item) => item.data);
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  if (groups.length > 0) {
    // 覆盖 electron.exe 自带的图标组
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groups[0].id, groups[0].lang, iconIcons);
  } else {
    res.entries.push(ResEdit.Resource.IconGroupEntry.create(1, 1033, iconIcons));
  }

  const parts = context.packager.appInfo.version.split('.').map((n) => Number(n) || 0);
  const quad = [parts[0] || 0, parts[1] || 0, parts[2] || 0, parts[3] || 0];
  const versionInfo = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
  if (versionInfo) {
    versionInfo.setFileVersion(...quad);
    versionInfo.setProductVersion(...quad);
    versionInfo.setStringValues(
      { lang: 1033, codepage: 1200 },
      {
        CompanyName: 'FrameCut',
        FileDescription: 'FrameCut 视频剪辑器',
        ProductName: 'FrameCut',
        LegalCopyright: 'Copyright © 2026 FrameCut',
        OriginalFilename: exeName,
      },
    );
    versionInfo.outputToResourceEntries(res.entries);
  }

  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log(`[afterPack] 已写入图标与版本信息：${exeName}`);
};