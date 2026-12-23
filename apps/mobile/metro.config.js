// Expo's default Metro config detects the pnpm monorepo on its own (watches
// the workspace root, resolves packages/*). NativeWind compiles global.css.
// Sentry's version of it adds debug ids so crash reports map to the source.
const { getSentryExpoConfig } = require('@sentry/react-native/metro');
const { withNativeWind } = require('nativewind/metro');

const config = getSentryExpoConfig(__dirname);

module.exports = withNativeWind(config, { input: './src/global.css' });
