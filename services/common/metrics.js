const values = new Map();

function key(name, labels = {}) {
  const parts = Object.keys(labels)
    .sort()
    .map((label) => `${label}=${labels[label]}`);
  return `${name}{${parts.join(',')}}`;
}

function labelsText(labels) {
  const names = Object.keys(labels);
  if (names.length === 0) return '';
  return `{${names.sort().map((name) => `${name}="${String(labels[name]).replace(/"/g, '\\"')}"`).join(',')}}`;
}

function add(name, amount = 1, labels = {}) {
  const id = key(name, labels);
  const current = values.get(id) || { name, labels, value: 0 };
  current.value += amount;
  values.set(id, current);
}

function set(name, value, labels = {}) {
  values.set(key(name, labels), { name, labels, value });
}

function histogram(name, value, buckets, labels = {}) {
  add(`${name}_count`, 1, labels);
  add(`${name}_sum`, value, labels);

  // Prometheus histogram buckets are cumulative, not mutually exclusive.
  for (const bucket of buckets) {
    if (value <= bucket) {
      add(`${name}_bucket`, 1, { ...labels, le: bucket });
    }
  }
  add(`${name}_bucket`, 1, { ...labels, le: '+Inf' });
}

function render() {
  return [...values.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((item) => `${item.name}${labelsText(item.labels)} ${item.value}`)
    .join('\n') + '\n';
}

function timeMs() {
  // A monotonic clock avoids wall-clock adjustments corrupting latency samples.
  const start = process.hrtime.bigint();
  return () => Number(process.hrtime.bigint() - start) / 1e6;
}

module.exports = { add, histogram, render, set, timeMs };
