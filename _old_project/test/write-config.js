const fs = require('node:fs');

const apiUrl = process.env.FRAUD_API_URL;
if (!apiUrl) {
    throw new Error('Set FRAUD_API_URL to the deployed Flask API URL.');
}

const parsedUrl = new URL(apiUrl);
if (parsedUrl.protocol !== 'https:' && parsedUrl.hostname !== 'localhost') {
    throw new Error('FRAUD_API_URL must use HTTPS outside local development.');
}

fs.writeFileSync(
    'config.js',
    `window.FRAUD_API_URL = ${JSON.stringify(apiUrl.replace(/\/$/, ''))};\n`,
    'utf8',
);
