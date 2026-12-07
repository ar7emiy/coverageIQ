import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, '../../..');
export const skillsDir = path.join(repoRoot, 'skills');
export const samplePdf = path.join(repoRoot, 'test_coverageIQ_data/input/008_DO_Policy_Wordings.pdf');
export const stubPdf = path.join(repoRoot, 'test_coverageIQ_data/input/004_Beacon_Robotics_DO_Renewal.pdf');
