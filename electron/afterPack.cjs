const path = require("path");
const { flipFuses, FuseVersion, FuseV1Options } = require("@electron/fuses");

exports.default = async function afterPack(context) {
  const { electronPlatformName, appOutDir, packager } = context;
  const productFilename = packager.appInfo.productFilename;

  let electronBinaryPath;
  if (electronPlatformName === "darwin" || electronPlatformName === "mas") {
    electronBinaryPath = path.join(appOutDir, `${productFilename}.app`);
  } else if (electronPlatformName === "win32") {
    electronBinaryPath = path.join(appOutDir, `${productFilename}.exe`);
  } else {
    electronBinaryPath = path.join(appOutDir, packager.executableName);
  }

  await flipFuses(electronBinaryPath, {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: electronPlatformName === "darwin",
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
  });
};
