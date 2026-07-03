const http = require('http');
const metrics = require('./metrics');

function startMetricsServer(port, serviceName) {
  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', service: serviceName }));
      return;
    }

    if (req.url === '/metrics') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(metrics.render());
      return;
    }

    res.writeHead(404);
    res.end();
  });

  server.listen(port, () => {
    console.log(`${serviceName} metrics listening on port ${port}`);
  });

  return server;
}

module.exports = { startMetricsServer };
