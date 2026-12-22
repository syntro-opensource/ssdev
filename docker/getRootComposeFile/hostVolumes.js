const os = require('os');

/**
 * hostVolumes - returns the volume list for the host container
 * These can differ, as for linux systems, we share the '/etc/passwd' file
 *
 * @param  {object} args the arguments from the cli
 * @return {object}      the volume list with the 'volumes' key
 */
function hostVolumes(args, { includeHostUser = true } = {}) { // eslint-disable-line no-unused-vars
  const moduleMode = args.mode === 'module';
  const volumes = moduleMode
    ? {
      working_dir: '/var/www/html',
      volumes: [
        {
          type: 'bind',
          source: process.cwd(),
          target: '/workspace/module',
        },
        {
          type: 'volume',
          source: 'module_data',
          target: '/var/www/html',
        },
      ],
    }
    : {
      volumes: [
        '${PWD}:/var/www/html', // eslint-disable-line no-template-curly-in-string
      ],
    };
  if (includeHostUser && os.platform() !== 'darwin' && os.platform() !== 'win32') {
    volumes.volumes = [
      ...volumes.volumes,
      '/etc/passwd:/etc/passwd:ro',
    ];
  }
  return volumes;
}

module.exports = hostVolumes;
