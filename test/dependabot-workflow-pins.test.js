'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const workflows = fs.readdirSync(path.join(root, '.github', 'workflows'))
  .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
  .map((f) => fs.readFileSync(path.join(root, '.github', 'workflows', f), 'utf8'));
const expected = {
  'actions/setup-node': ['949feb2413d6458794dcd2491c4babbbce0c15c1', 'v7.1.0'],
  'actions/setup-dotnet': ['0f4a354dd5547a28c70b7853dbd95d5b67886e73', 'v6.1.0'],
  'actions/upload-artifact': ['cf430e030ddbb5b0abf93d22962f4752f3646cd9', 'v7.0.2'],
  'signpath/github-action-submit-signing-request': ['4a84eb4ad763290f059275786f2deed97c2c672b', 'v3.1'],
  'actions/download-artifact': ['9000827ccba6bdab643e8b6fd33ac0654aef8333', 'v8.0.2'],
  'actions/dependency-review-action': ['bbc44d14a204704ccc493733616cd1e93a0321ec', 'v5.0.1'],
  'ossf/scorecard-action': ['23f22cd43608bae7a1f1fa2603d7314dee9538a5', 'v2.6.0'],
  'github/codeql-action/upload-sarif': ['33d7b85da1a04171e211befe2c739303b9a4c066', 'v4.39.3'],
  'zizmorcore/zizmor-action': ['45d7276c9ca790aabd705e31ca99c6185c3e76dd', 'v0.8.1'],
};
test('Dependabot GitHub Actions updates retain reviewed immutable SHA pins', () => {
  const counts = {};
  for (const [action, [sha, version]] of Object.entries(expected)) {
    const needle = `${action}@${sha} # ${version}`;
    const references = workflows.flatMap((body) => body.split(/\r?\n/).filter((line) => line.trim().startsWith('uses: '+action+'@') || line.trim().startsWith('- uses: '+action+'@')));
    assert.ok(references.length, `missing action: ${action}`);
    for (const ref of references) assert.ok(ref.includes(needle), `unexpected pin: ${ref}`);
    counts[action] = references.length;
  }
  assert.deepEqual(counts, {
    'actions/setup-node': 2,
    'actions/setup-dotnet': 1,
    'actions/upload-artifact': 12,
    'signpath/github-action-submit-signing-request': 2,
    'actions/download-artifact': 2,
    'actions/dependency-review-action': 1,
    'ossf/scorecard-action': 1,
    'github/codeql-action/upload-sarif': 5,
    'zizmorcore/zizmor-action': 1,
  });
});
test('npm lockfile metadata matches patched Express and Nodemailer releases', () => {
  const pkg = require('../package.json');
  const lock = require('../package-lock.json');
  const semvers = {express:'4.22.3', nodemailer:'10.1.4'};
  assert.equal(pkg.version,lock.version);
  for (const [name,version] of Object.entries(semvers)) {
    assert.equal(pkg.dependencies[name], `^${version}`);
    assert.equal(lock.packages[''].dependencies[name], `^${version}`);
    assert.equal(lock.packages[`node_modules/${name}`].version, version);
    assert.match(lock.packages[`node_modules/${name}`].resolved, new RegExp(`${name}-${version.replaceAll('.', '\\.')}\\.tgz$`));
    assert.match(lock.packages[`node_modules/${name}`].integrity, /^sha512-[a-zA-Z0-9+/]+={0,2}$/);
  }
  assert.equal(lock.packages['node_modules/qs'].version, '6.17.2');
});
