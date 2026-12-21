const { withGradleProperties } = require('@expo/config-plugins');

module.exports = function withKotlinVersion(config) {
  return withGradleProperties(config, (modConfig) => {
    const properties = modConfig.modResults.filter(
      (property) => property.type !== 'property' || property.key !== 'android.kotlinVersion',
    );

    properties.push({
      type: 'property',
      key: 'android.kotlinVersion',
      value: '2.4.0',
    });

    modConfig.modResults = properties;
    return modConfig;
  });
};
