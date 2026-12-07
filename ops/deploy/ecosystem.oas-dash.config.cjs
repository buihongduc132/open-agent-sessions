// pm2 app for the OAS usage dashboard. Started by ops/deploy/oas-dash.sh from the repo root.
const path = require("node:path");

const root = path.resolve(__dirname, "..", "..");

module.exports = {
  apps: [
    {
      name: "oas-dash",
      cwd: root,
      // Run bun as the executable: pm2's bun container require()s the script and bin/oas has top-level await.
      script: process.env.BUN_BIN || "/home/bhd/.bun/bin/bun",
      args: "bin/oas dash serve",
      interpreter: "none",
      env: { OAS_DASH_PORT: "8797", OAS_DASH_HOST: "127.0.0.1" },
      autorestart: true,
      max_restarts: 10,
      time: true,
    },
  ],
};
