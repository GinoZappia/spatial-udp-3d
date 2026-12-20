const appJson = require('./app.json');

module.exports = () => {
  const baseUrl = (process.env.EXPO_PUBLIC_BASE_URL || '').trim();
  const baseConfig = appJson.expo;

  if (!baseUrl) {
    return baseConfig;
  }

  return {
    ...baseConfig,
    experiments: {
      ...(baseConfig.experiments || {}),
      baseUrl,
    },
  };
};
