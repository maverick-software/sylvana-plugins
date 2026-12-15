// Builds, signs, verifies, commits and pushes the catalog in one step.
//   node scripts/publish.mjs <path to current.pem> ["commit message"]
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [key, message = 'Publish plugin library'] = process.argv.slice(2);
if (!key) throw Error('Usage: node scripts/publish.mjs <path to current.pem> ["commit message"]');
const run = (cmd, args) => execFileSync(cmd, args, {cwd: root, stdio: 'inherit'});
run(process.execPath, ['scripts/build-index.mjs']);
run(process.execPath, ['scripts/keys.mjs', 'sign', path.resolve(key)]);
run(process.execPath, ['scripts/keys.mjs', 'verify']);
run(process.execPath, ['scripts/build-index.mjs', '--check']);
run('git', ['add', '-A']);
try { run('git', ['commit', '-m', message]); } catch { console.log('Nothing new to commit.'); }
run('git', ['push', '-u', 'origin', 'main']);
console.log('Published. Sylvana picks it up at its next library check.');
