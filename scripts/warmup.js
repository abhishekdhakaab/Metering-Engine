const { execSync } = require('child_process');
console.log('Warming up (50 TPS × 4s)...');
execSync(
  'node scripts/simulate-load.js --url http://localhost:3001/events --keys-file .local/bench-resume-keys.json --tps 50 --duration 4 --concurrency 20',
  { stdio: 'inherit', env: process.env }
);
console.log('Warm-up complete. Waiting 5s before benchmark...');
setTimeout(() => {}, 5000);
