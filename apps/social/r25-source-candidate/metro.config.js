const path = require('node:path');
const fs = require('node:fs');
const {getDefaultConfig} = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const expoResolveRequest = config.resolver.resolveRequest;
const applicationEntry = path.join(__dirname, 'index.ts');

// Metro must watch the real location when dependencies are linked outside the
// project. Preserve Expo's resolver and its existing search paths.
const localModules = path.join(__dirname, 'node_modules');
if (fs.existsSync(localModules)) {
  const realModules = fs.realpathSync(localModules);
  if (realModules !== localModules) {
    config.watchFolders = [...new Set([...(config.watchFolders || []), realModules])];
    config.resolver.nodeModulesPaths = [...new Set([...(config.resolver.nodeModulesPaths || []), realModules])];
  }
}

// Linked packages must share the application's React Native runtime. Resolving
// a peer from its external real path otherwise installs a second AppRegistry:
// Expo registers the root in one instance while Native starts the other.
// Keep Expo's normal resolver and package exports, changing only the lookup
// origin for React Native itself and its supported subpaths.
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const origin = moduleName === 'react-native' || moduleName.startsWith('react-native/')
    ? {...context, originModulePath: applicationEntry}
    : context;
  return expoResolveRequest
    ? expoResolveRequest(origin, moduleName, platform)
    : context.resolveRequest(origin, moduleName, platform);
};

module.exports = config;
