module.exports = {
  apps: [
    {
      name: 'parkpro',
      script: 'server/index.ts',
      interpreter: 'node',
      node_args: '--import tsx',
      cwd: '/var/www/parkpro',
      env: {
        NODE_ENV: 'production',
        PORT: '4000',
        DB_PATH: '/var/lib/parkpro/parkpro.db',
      },
      max_memory_restart: '500M',
      restart_delay: 5000,
      time: true,
    },
  ],
}
