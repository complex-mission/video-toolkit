const path = require('path');

module.exports = {
  packagerConfig: {
    asar: true,
    icon: path.resolve(__dirname, 'assets/icon'),
    extraResource: [
      path.resolve(__dirname, 'bin')
    ],
    name: 'VideoToolkit',
    executableName: 'VideoToolkit',
    appCopyright: 'Copyright © 2026',
  },
  makers: [
    {
      name: '@electron-forge/maker-nsis',
      config: {
        name: 'VideoToolkit',
        setupIcon: path.resolve(__dirname, 'assets/icon.ico'),
        installerIcon: path.resolve(__dirname, 'assets/icon.ico'),
        uninstallerIcon: path.resolve(__dirname, 'assets/icon.ico'),
        allowToChangeInstallationDirectory: true,
        perMachine: false,
        unicode: true,
        include: path.resolve(__dirname, 'build/installer.nsh'),
        script: path.resolve(__dirname, 'build/installer.nsh'),
      }
    }
  ],
  plugins: [
    {
      name: '@electron-forge/plugin-auto-unpack-natives',
      config: {}
    }
  ]
};
