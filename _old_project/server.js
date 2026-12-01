const express = require('express');
const http = require('node:http');
const path = require('node:path');

const app = express();
app.disable('x-powered-by');

const FLASK_URL = process.env.FRAUD_API_URL || 'http://127.0.0.1:5000';
const parsedFlask = new URL(FLASK_URL);

// Proxy /api/* requests to the Flask backend
app.use('/api', (clientReq, clientRes) => {
    const options = {
        hostname: parsedFlask.hostname,
        port: parsedFlask.port || (parsedFlask.protocol === 'https:' ? 443 : 80),
        path: `/api${clientReq.url}`,
        method: clientReq.method,
        headers: {
            ...clientReq.headers,
            host: parsedFlask.host,
        },
    };

    const proxyReq = http.request(options, (proxyRes) => {
        clientRes.writeHead(proxyRes.statusCode, proxyRes.headers);
        proxyRes.pipe(clientRes);
    });

    proxyReq.on('error', (err) => {
        clientRes.status(503).json({
            error: `Flask backend is offline at ${FLASK_URL}. Start it with: python backend/app.py (${err.message})`,
        });
    });

    clientReq.pipe(proxyReq);
});

// Serve static frontend files from test/
app.use(express.static(path.join(__dirname, 'test')));

// Catch-all route to serve index.html
app.use((_req, res) => {
    res.sendFile(path.join(__dirname, 'test', 'index.html'));
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
    console.log(`FraudShield frontend serving at http://localhost:${port}`);
    console.log(`Proxying /api requests to Flask backend at ${FLASK_URL}`);
});
