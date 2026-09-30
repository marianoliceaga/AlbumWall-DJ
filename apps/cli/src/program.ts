import { Command } from 'commander';
import { processIo, type CliIo } from './io';
import { runPlan, type PlanOptions } from './plan-command';

const NOT_IMPLEMENTED = 'Aún no implementado: llega en la fase';

export function buildProgram(io: CliIo = processIo): Command {
  const program = new Command()
    .name('batidj')
    .description('Planifica y reproduce sesiones en Spotify por estilos, BPM y tramos de tiempo.')
    .configureOutput({ writeOut: (s) => io.out(s), writeErr: (s) => io.err(s) });

  program
    .command('plan')
    .description('Genera el plan de la sesión y lo muestra como tabla (no reproduce).')
    .option('--styles <lista>', 'uno o varios estilos separados por comas')
    .option('--bpm <min-max>', 'rango global de BPM (filtro duro), p. ej. 120-128')
    .option('--duration <duración>', 'duración total sin segmentos, p. ej. 60m; "inf" = continua')
    .option('--plan <tramos>', 'tramos, p. ej. "10m@118, 20m@122, 15m@124>128"')
    .option('--spec <fichero>', 'especificación en JSON o YAML')
    .option('--shape <forma>', 'curva con solo rango: asc, flat, desc o wave')
    .option('--bpm-tol <pct>', 'tolerancia de BPM, p. ej. 3%')
    .option('--no-halftime', 'desactiva la interpretación mitad/doble tempo')
    .option('--trim <duración>', 'recorte máximo por pista, p. ej. 45s (0 = sin recortes)')
    .option('--crossfade <duración>', 'fundido entre pistas, p. ej. 8s (0 = una tras otra)')
    .option('--seed <n>', 'semilla para un plan reproducible')
    .option(
      '--catalog <origen>',
      'origen de las pistas: audius (por defecto), local, synthetic o varios: audius,local',
    )
    .option('--music-dir <carpeta>', 'carpeta de música para --catalog local (o BATIDJ_MUSIC_DIR)')
    .option('--no-cache', 'no usar ni guardar la caché de búsquedas y etiquetas')
    .option('--json', 'salida en JSON')
    .action(async (options: PlanOptions) => {
      io.setExitCode(await runPlan(options, io));
    });

  program
    .command('play')
    .description('Envía el plan a un dispositivo Spotify Connect (modo «Cola Spotify»).')
    .action(() => {
      program.error(`${NOT_IMPLEMENTED} 3.`, { exitCode: 2, code: 'batidj.notImplemented' });
    });

  program
    .command('login')
    .description('Inicia sesión en Spotify (PKCE con redirect en 127.0.0.1).')
    .action(() => {
      program.error(`${NOT_IMPLEMENTED} 2.`, { exitCode: 2, code: 'batidj.notImplemented' });
    });

  return program;
}
