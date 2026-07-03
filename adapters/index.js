const name = process.env.DOMAIN_ADAPTER || 'generic';

let adapter;
try {
  adapter = require(`./${name}`);
} catch (err) {
  throw new Error(
    `Unknown adapter "${name}". ` +
    `Create adapters/${name}.js with parseEvent, getUnit, getRateKey, and enrichMetadata.`
  );
}

module.exports = adapter;
