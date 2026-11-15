import { add } from './add.js';
import { daemon } from './daemon.js';
import { done } from './done.js';
import { doctor } from './doctor.js';
import { edit } from './edit.js';
import { fire } from './fire.js';
import { importCmd } from './import.js';
import { install } from './install.js';
import { list } from './list.js';
import { next } from './next.js';
import { report } from './report.js';
import { rm } from './rm.js';
import { runs } from './runs.js';
import { serve } from './serve.js';
import { show } from './show.js';
import { snooze } from './snooze.js';
import { tick } from './tick.js';
import { ui } from './ui.js';
import { uninstall } from './uninstall.js';
import type { Register } from './types.js';

/** Every command, in help order. Import, install, uninstall and doctor append here. */
export const commands: Register[] = [
  add,
  edit,
  list,
  show,
  next,
  snooze,
  rm,
  done,
  fire,
  runs,
  report,
  tick,
  serve,
  install,
  uninstall,
  doctor,
  importCmd,
  daemon,
  ui,
];
