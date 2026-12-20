import { htmlPlayer } from './player';
import { probe } from './peacock/dom';

export const peacock = htmlPlayer(probe.video, probe.signals, probe.clocks);
