// Signing keys for the plugin library index.
//   node scripts/keys.mjs new <folder outside this repo>   creates current.pem and standby.pem there and prints the public keys
//   node scripts/keys.mjs sign <current.pem> [key id]       writes catalog/index.json.sig (key id defaults to "current")
//   node scripts/keys.mjs verify                             checks catalog/index.json.sig against keys.json
// Never put a private key in this repository, an issue or a log. current lives in the catalog-publish environment secret (backup in LastPass); standby stays in LastPass only.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify} from 'node:crypto';
import {rawPublicKey} from './lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [command, arg, id = 'current'] = process.argv.slice(2);
const index = path.join(root, 'catalog/index.json'), sig = index + '.sig';

if (command === 'new') {
  if (!arg) throw Error('Give a folder outside the repository for the private keys.');
  if (path.resolve(arg).startsWith(root)) throw Error('Keep private keys outside the repository.');
  fs.mkdirSync(arg, {recursive: true});
  const keys = {};
  for (const name of ['current', 'standby']) {
    const {publicKey, privateKey} = generateKeyPairSync('ed25519');
    fs.writeFileSync(path.join(arg, `${name}.pem`), privateKey.export({format: 'pem', type: 'pkcs8'}), {flag: 'wx', mode: 0o600});
    keys[name] = rawPublicKey(publicKey);
  }
  fs.writeFileSync(path.join(root, 'keys.json'), JSON.stringify(keys, null, 1) + '\n');
  console.log('Private keys saved in', path.resolve(arg));
  console.log('Public keys (also written to keys.json; paste into the app\'s library.rs KEYS):');
  for (const [name, key] of Object.entries(keys)) console.log(`  ("${name}", "${key}"),`);
} else if (command === 'sign') {
  const key = createPrivateKey(fs.readFileSync(arg));
  const bytes = fs.readFileSync(index);
  const signature = sign(null, bytes, key).toString('base64');
  const keys = JSON.parse(fs.readFileSync(path.join(root, 'keys.json'), 'utf8'));
  if (keys[id] !== rawPublicKey(createPublicKey(key))) throw Error(`This private key is not the "${id}" key in keys.json.`);
  fs.writeFileSync(sig, JSON.stringify({key: id, signature}) + '\n');
  console.log(`Signed catalog/index.json with the "${id}" key.`);
} else if (command === 'verify') {
  const keys = JSON.parse(fs.readFileSync(path.join(root, 'keys.json'), 'utf8'));
  const s = JSON.parse(fs.readFileSync(sig, 'utf8'));
  if (!keys[s.key]) throw Error(`Unknown key id ${s.key}.`);
  const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(keys[s.key], 'base64')]);
  const ok = verify(null, fs.readFileSync(index), createPublicKey({key: der, format: 'der', type: 'spki'}), Buffer.from(s.signature, 'base64'));
  if (!ok) { console.error('Signature does not match catalog/index.json.'); process.exit(1); }
  console.log(`Signature valid (${s.key} key).`);
} else {
  console.log('Usage: node scripts/keys.mjs new <folder> | sign <current.pem> [key id] | verify');
}
