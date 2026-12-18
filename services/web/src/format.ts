import { compareShapes, type Path } from '../../../packages/schema/compare.js';
import type { Observation } from '../../../packages/storage/baselines.js';
import type { Sample } from '../../../packages/storage/alerts.js';

export function pathLabel(path: Path): string {
  return path.length ? '/' + path.map((segment) =>
    segment === null ? '[]' : segment.replaceAll('~', '~0').replaceAll('/', '~1'),
  ).join('/') : '(root)';
}

export function observationChanges(observation: Observation) {
  return observation.before && observation.shape ? compareShapes(observation.before.shape, observation.shape) : [];
}

export function sampleText(sample: Sample): string {
  if (!sample.available) return 'Unavailable';
  if (!sample.present) return 'Missing';
  return sample.json + (sample.truncated ? '…' : '');
}
