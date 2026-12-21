import {
  jest,
  describe,
  test,
  expect,
  beforeEach,
  afterEach,
} from '@jest/globals';

const fs = require('fs');
const os = require('os');
const path = require('path');

const {setupConsoleMocks} = require('./testUtils.js');
const cloudsmithUpload = require('../actions/cloudsmith_upload/publish.js');
const {
  buildCommand,
  classifyPackage,
  fetchDistributionVersions,
  fetchLinuxMintBases,
  listPackageFiles,
  linuxMintTargets,
  main,
  parseBoolean,
  parseLinuxMintBase,
  resolveDistributionVersion,
  setOutput,
} = cloudsmithUpload;

let consoleMocks;
let tempDirectory;

beforeEach(() => {
  consoleMocks = setupConsoleMocks();
  tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudsmith-upload-'));
});

afterEach(() => {
  consoleMocks.restore();
  fs.rmSync(tempDirectory, {force: true, recursive: true});
});

function writePackage(filename, directory = tempDirectory) {
  const packagePath = path.join(directory, filename);
  fs.writeFileSync(packagePath, 'fixture');
  return packagePath;
}

function createEnvironment(overrides = {}) {
  return {
    GITHUB_OUTPUT: path.join(tempDirectory, 'github-output'),
    INPUT_DRY_RUN: 'true',
    INPUT_OWNER: 'example-workspace',
    INPUT_PACKAGE_PATH: tempDirectory,
    INPUT_REPOSITORY: 'beta',
    ...overrides,
  };
}

const mintConfigs = {
  vanessa: '[general]\ncodename=vanessa\nbase_codename=jammy\n[mirrors]\nbase_default=http://archive.ubuntu.com/ubuntu',
  wilma: '[general]\ncodename=wilma\nbase_codename=noble\n[mirrors]\nbase_default=http://archive.ubuntu.com/ubuntu',
  zena: '[general]\ncodename=zena\nbase_codename=noble\n[mirrors]\nbase_default=http://archive.ubuntu.com/ubuntu',
};

function createFetch(distributions, configs = mintConfigs) {
  return jest.fn(async (url) => {
    const mint = url.match(/\/mintsources\/([^/]+)\/mintsources\.conf$/);
    if (mint) {
      const value = configs[mint[1]];
      return {
        ok: value !== undefined,
        status: value === undefined ? 404 : 200,
        text: async () => value,
      };
    }
    const distro = url.match(/\/distros\/([^/]+)\/$/)[1];
    const value = distributions[distro];
    if (value instanceof Error) {
      return {ok: false, status: value.message};
    }
    return {
      ok: true,
      json: async () => ({versions: value}),
    };
  });
}

describe('action definition', () => {
  test('passes the action path through the environment for container jobs', () => {
    const definition = fs.readFileSync(
      path.join(process.cwd(), 'actions/cloudsmith_upload/action.yml'),
      'utf8',
    );

    expect(definition).toContain('CLOUDSMITH_UPLOAD_ACTION_PATH: ${{ github.action_path }}');
    expect(definition).toContain(
      'const script = require(`${process.env.CLOUDSMITH_UPLOAD_ACTION_PATH}/publish.js`);',
    );
    expect(definition).not.toContain("require('${{ github.action_path }}/publish.js')");
  });
});

describe('parseBoolean', () => {
  test('parses explicit booleans and empty fallbacks', () => {
    expect(parseBoolean('true', false)).toBe(true);
    expect(parseBoolean('false', true)).toBe(false);
    expect(parseBoolean('', true)).toBe(true);
    expect(parseBoolean(undefined, false)).toBe(false);
  });

  test('rejects other values', () => {
    expect(() => parseBoolean('yes', false)).toThrow('Expected a boolean input, received "yes".');
  });
});

describe('listPackageFiles', () => {
  test('recursively finds, sorts, and deduplicates package files', () => {
    const nested = path.join(tempDirectory, 'nested');
    fs.mkdirSync(nested);
    const rpm = writePackage('z.rpm', nested);
    const deb = writePackage('a.deb');
    const apk = writePackage('sunshine_1.2.3_alpine3.24_x86_64.apk');
    writePackage('ignored.txt');

    expect(listPackageFiles([tempDirectory, deb])).toEqual([deb, rpm, apk]);
  });

  test('rejects a missing package path', () => {
    expect(() => listPackageFiles([path.join(tempDirectory, 'missing')])).toThrow(
      'Package path does not exist:',
    );
  });
});

describe('classifyPackage', () => {
  test.each([
    ['sunshine_2026.908.0_alpine3.24_x86_64.apk', 'alpine', 'alpine', '3.24'],
    ['sunshine-alpine-v3.24-aarch64.apk', 'alpine', 'alpine', 'v3.24'],
    ['libjq-1.0.3-alpine-any-version-x86_64.apk', 'alpine', 'alpine', 'any-version'],
    ['helloworld_1.2.3-1+debiantrixie_amd64.deb', 'deb', 'debian', 'trixie'],
    ['helloworld_1.2.3-1+ubuntu22.04_arm64.deb', 'deb', 'ubuntu', '22.04'],
    ['helloworld-ubuntu-24.04-amd64.deb', 'deb', 'ubuntu', '24.04'],
    ['HelloWorld-1.2.3-1.fc44.x86_64.rpm', 'rpm', 'fedora', '44'],
    ['HelloWorld-1.2.3-1.suse.lp156.aarch64.rpm', 'rpm', 'opensuse', '15.6'],
    ['HelloWorld-1.2.3-1.suse.tw.x86_64.rpm', 'rpm', 'opensuse', 'tumbleweed'],
    ['HelloWorld-1.2.3-1.suse.tumbleweed.x86_64.rpm', 'rpm', 'opensuse', 'tumbleweed'],
    ['HelloWorld-1.2.3-1.suse.tw20261118.aarch64.rpm', 'rpm', 'opensuse', 'tumbleweed'],
    ['HelloWorld-1.2.3-1.suse.tw20261120.x86_64.rpm', 'rpm', 'opensuse', 'tumbleweed'],
  ])('classifies %s', (filename, format, distro, releaseHint) => {
    expect(classifyPackage(filename)).toMatchObject({filename, format, distro, releaseHint});
  });

  test.each([
    'package.apk',
    'package.deb',
    'package.rpm',
    'package.zip',
    'HelloWorld-1.2.3-1.suse.tw2026112.x86_64.rpm',
    'HelloWorld-1.2.3-1.suse.tw2026112x.x86_64.rpm',
    'HelloWorld-1.2.3-1.suse.tw202611200.x86_64.rpm',
  ])('does not guess a target for %s', (filename) => {
    expect(classifyPackage(filename)).toBeNull();
  });
});

describe('resolveDistributionVersion', () => {
  const versions = [
    {name: '22.04 LTS Jammy Jellyfish', slug: 'jammy'},
    {name: '13 (Trixie)', slug: 'trixie'},
    {name: '3.24', slug: 'v3.24'},
    {name: 'Any Version', slug: 'any-version'},
  ];

  test('matches an exact slug or a numeric display version', () => {
    expect(resolveDistributionVersion('TRIXIE', versions)).toBe('trixie');
    expect(resolveDistributionVersion('22.04', versions)).toBe('jammy');
    expect(resolveDistributionVersion('3.24', versions)).toBe('v3.24');
    expect(resolveDistributionVersion('v3.24', versions)).toBe('v3.24');
    expect(resolveDistributionVersion('any-version', versions)).toBe('any-version');
  });

  test('returns null for an unsupported version', () => {
    expect(resolveDistributionVersion('26.10', versions)).toBeNull();
  });
});

describe('fetchDistributionVersions', () => {
  test('uses either a bare API host or an existing v1 base', async () => {
    const fetchImpl = createFetch({ubuntu: [{name: '22.04', slug: 'jammy'}]});

    await expect(fetchDistributionVersions('https://api.example.test/', 'ubuntu', fetchImpl)).resolves.toHaveLength(1);
    await fetchDistributionVersions('https://api.example.test/v1', 'ubuntu', fetchImpl);

    expect(fetchImpl).toHaveBeenNthCalledWith(1, 'https://api.example.test/v1/distros/ubuntu/');
    expect(fetchImpl).toHaveBeenNthCalledWith(2, 'https://api.example.test/v1/distros/ubuntu/');
  });

  test('rejects API errors and invalid payloads', async () => {
    const failure = createFetch({ubuntu: new Error('503')});
    const invalid = jest.fn(async () => ({ok: true, json: async () => ({versions: null})}));

    await expect(fetchDistributionVersions('https://api.test', 'ubuntu', failure)).rejects.toThrow('HTTP 503');
    await expect(fetchDistributionVersions('https://api.test', 'ubuntu', invalid)).rejects.toThrow(
      'returned no versions',
    );
  });
});

describe('buildCommand', () => {
  const target = {
    distro: 'ubuntu',
    file: '/tmp/package.deb',
    format: 'deb',
    release: 'jammy',
  };

  test('includes requested Debian upload options', () => {
    expect(buildCommand(target, {
      component: 'main',
      owner: 'example-workspace',
      republish: true,
      repository: 'beta',
      tags: 'helloworld,beta',
      waitForSync: false,
    })).toEqual([
      'push',
      'deb',
      'example-workspace/beta/ubuntu/jammy',
      '/tmp/package.deb',
      '--component',
      'main',
      '--tags',
      'helloworld,beta',
      '--republish',
      '--no-wait-for-sync',
    ]);
  });

  test('omits empty options and Debian components for RPMs', () => {
    expect(buildCommand({...target, format: 'rpm'}, {
      component: 'main',
      owner: 'example-workspace',
      republish: false,
      repository: 'stable',
      tags: '',
      waitForSync: true,
    })).toEqual(['push', 'rpm', 'example-workspace/stable/ubuntu/jammy', '/tmp/package.deb']);
  });

  test('builds an Alpine distribution target', () => {
    expect(buildCommand({
      distro: 'alpine',
      file: '/tmp/package.apk',
      format: 'alpine',
      release: 'v3.24',
    }, {
      component: 'main',
      owner: 'example-workspace',
      republish: false,
      repository: 'stable',
      tags: '',
      waitForSync: true,
    })).toEqual([
      'push',
      'alpine',
      'example-workspace/stable/alpine/v3.24',
      '/tmp/package.apk',
    ]);
  });
});

describe('Linux Mint package bases', () => {
  test('reads Ubuntu and Debian bases from Linux Mint configuration', () => {
    expect(parseLinuxMintBase(mintConfigs.wilma, 'wilma')).toEqual({distro: 'ubuntu', release: 'noble'});
    expect(parseLinuxMintBase([
      '[general]', 'codename=debbie', 'base_codename=buster',
      '[mirrors]', 'base_default=https://deb.debian.org/debian',
    ].join('\n'), 'debbie')).toEqual({distro: 'debian', release: 'buster'});
    expect(() => parseLinuxMintBase(mintConfigs.wilma, 'zena')).toThrow('Linux Mint zena');
  });

  test('fetches Cloudsmith Mint slugs and skips those without official configuration', async () => {
    const versions = [
      {name: '22 (Wilma)', slug: 'wilma'},
      {name: '22.3 (Zena)', slug: 'zena'},
      {name: '21 (Vanessa)', slug: 'vanessa'},
      {name: '6 (Bookworm)', slug: 'bookworm'},
      {name: 'Any Version', slug: 'any-version'},
    ];
    const fetchImpl = createFetch({});

    await expect(fetchLinuxMintBases(versions, fetchImpl)).resolves.toEqual([
      {slug: 'wilma', distro: 'ubuntu', release: 'noble'},
      {slug: 'zena', distro: 'ubuntu', release: 'noble'},
      {slug: 'vanessa', distro: 'ubuntu', release: 'jammy'},
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  test('fails when Linux Mint configuration cannot be checked', async () => {
    const fetchImpl = jest.fn(async () => ({ok: false, status: 503}));

    await expect(fetchLinuxMintBases([{name: '22 (Wilma)', slug: 'wilma'}], fetchImpl)).rejects.toThrow(
      'Linux Mint package-base lookup failed for wilma: HTTP 503.',
    );
  });

  test('routes DEBs using Mint metadata, including a future Ubuntu base', () => {
    const bases = [
      {slug: 'wilma', distro: 'ubuntu', release: 'noble'},
      {slug: 'xia', distro: 'ubuntu', release: 'noble'},
      {slug: 'vanessa', distro: 'ubuntu', release: 'jammy'},
      {slug: 'future', distro: 'ubuntu', release: 'resolute'},
      {slug: 'debbie', distro: 'debian', release: 'buster'},
    ];
    const plan = [
      {distro: 'ubuntu', file: '/tmp/noble.deb', format: 'deb', release: 'noble'},
      {distro: 'ubuntu', file: '/tmp/jammy.deb', format: 'deb', release: 'jammy'},
      {distro: 'debian', file: '/tmp/buster.deb', format: 'deb', release: 'buster'},
      {distro: 'ubuntu', file: '/tmp/other.deb', format: 'deb', release: 'resolute'},
    ];

    expect(linuxMintTargets(plan, bases)).toEqual([
      {distro: 'linuxmint', file: '/tmp/noble.deb', format: 'deb', release: 'wilma'},
      {distro: 'linuxmint', file: '/tmp/noble.deb', format: 'deb', release: 'xia'},
      {distro: 'linuxmint', file: '/tmp/jammy.deb', format: 'deb', release: 'vanessa'},
      {distro: 'linuxmint', file: '/tmp/buster.deb', format: 'deb', release: 'debbie'},
      {distro: 'linuxmint', file: '/tmp/other.deb', format: 'deb', release: 'future'},
    ]);
  });
});

describe('setOutput', () => {
  test('appends a GitHub output', () => {
    const output = path.join(tempDirectory, 'output');
    setOutput(output, 'count', 2);
    expect(fs.readFileSync(output, 'utf8')).toBe('count=2\n');
  });
});

describe('main', () => {
  const distributions = {
    alpine: [
      {name: '3.24', slug: 'v3.24'},
    ],
    debian: [
      {name: '13 (Trixie)', slug: 'trixie'},
    ],
    fedora: [
      {name: '44 (forty four)', slug: '44'},
    ],
    linuxmint: [
      {name: '22 (Wilma)', slug: 'wilma'},
      {name: '21 (Vanessa)', slug: 'vanessa'},
    ],
    opensuse: [
      {name: '15.6', slug: '15.6'},
    ],
    pop: [
      {name: '22.04 Jammy Jellyfish', slug: 'jammy'},
      {name: 'Any Version', slug: 'any-version'},
    ],
    ubuntu: [
      {name: '22.04 LTS Jammy Jellyfish', slug: 'jammy'},
    ],
  };

  test('builds a dry-run plan, skips unsupported packages, and writes outputs', async () => {
    writePackage('sunshine_1.2.3_alpine3.24_x86_64.apk');
    writePackage('helloworld_1.2.3-1+ubuntu22.04_amd64.deb');
    writePackage('HelloWorld-1.2.3-1.fc44.x86_64.rpm');
    writePackage('HelloWorld-1.2.3-1.fc45.aarch64.rpm');
    writePackage('mystery.rpm');
    const env = createEnvironment({INPUT_FAIL_ON_UNMATCHED: 'false'});
    const execFileSyncImpl = jest.fn();

    const result = await main({
      env,
      execFileSyncImpl,
      fetchImpl: createFetch(distributions),
    });

    expect(result).toMatchObject({plannedCount: 5, publishedCount: 0, skippedCount: 2});
    expect(result.packagePlan).toEqual([
      {distro: 'fedora', filename: 'HelloWorld-1.2.3-1.fc44.x86_64.rpm', format: 'rpm', release: '44'},
      {distro: 'ubuntu', filename: 'helloworld_1.2.3-1+ubuntu22.04_amd64.deb', format: 'deb', release: 'jammy'},
      {
        distro: 'alpine',
        filename: 'sunshine_1.2.3_alpine3.24_x86_64.apk',
        format: 'alpine',
        release: 'v3.24',
      },
      {distro: 'linuxmint', filename: 'helloworld_1.2.3-1+ubuntu22.04_amd64.deb', format: 'deb', release: 'vanessa'},
      {distro: 'pop', filename: 'helloworld_1.2.3-1+ubuntu22.04_amd64.deb', format: 'deb', release: 'jammy'},
    ]);
    expect(execFileSyncImpl).not.toHaveBeenCalled();
    expect(consoleMocks.consoleOutput).toContain(
      '::warning::Skipping package with an unrecognized filename: mystery.rpm',
    );
    expect(consoleMocks.consoleOutput).toContain(
      '::warning::Skipping HelloWorld-1.2.3-1.fc45.aarch64.rpm; Cloudsmith does not yet support fedora/45.',
    );
    expect(fs.readFileSync(env.GITHUB_OUTPUT, 'utf8')).toContain('planned_count=5\n');
  });

  test('publishes resolved packages with default upload options', async () => {
    const packagePath = writePackage('helloworld-ubuntu-22.04-amd64.deb');
    const env = createEnvironment({
      GITHUB_OUTPUT: '',
      INPUT_DRY_RUN: 'false',
      INPUT_PACKAGE_PATH: `${packagePath}\n${packagePath}`,
    });
    const execFileSyncImpl = jest.fn();

    const result = await main({env, execFileSyncImpl, fetchImpl: createFetch(distributions)});

    expect(result).toMatchObject({plannedCount: 3, publishedCount: 3, skippedCount: 0});
    expect(execFileSyncImpl).toHaveBeenCalledWith(
      'cloudsmith',
      ['push', 'deb', 'example-workspace/beta/ubuntu/jammy', packagePath],
      {stdio: 'inherit'},
    );
    expect(execFileSyncImpl).toHaveBeenCalledWith(
      'cloudsmith',
      ['push', 'deb', 'example-workspace/beta/linuxmint/vanessa', packagePath],
      {stdio: 'inherit'},
    );
    expect(execFileSyncImpl).toHaveBeenCalledWith(
      'cloudsmith',
      ['push', 'deb', 'example-workspace/beta/pop/jammy', packagePath],
      {stdio: 'inherit'},
    );
  });

  test('reuses only matching Ubuntu DEBs for Pop!_OS and looks up its catalog once', async () => {
    writePackage('sunshine_1.2.3-1+ubuntu22.04_amd64.deb');
    writePackage('sunshine-ubuntu-jammy-arm64.deb');
    writePackage('sunshine-ubuntu-24.04-amd64.deb');
    writePackage('sunshine-debian-trixie-amd64.deb');
    const fetchImpl = createFetch({
      ...distributions,
      ubuntu: [...distributions.ubuntu, {name: '24.04 Noble Numbat', slug: 'noble'}],
      pop: [...distributions.pop, {name: '24.04', slug: 'different'}, {slug: 'trixie'}],
    });
    const env = createEnvironment({INPUT_API_HOST: 'https://api.example.test/v1/'});

    const result = await main({env, fetchImpl});

    expect(result.packagePlan.filter(({distro}) => distro === 'pop')).toEqual([
      {distro: 'pop', filename: 'sunshine-ubuntu-jammy-arm64.deb', format: 'deb', release: 'jammy'},
      {distro: 'pop', filename: 'sunshine_1.2.3-1+ubuntu22.04_amd64.deb', format: 'deb', release: 'jammy'},
    ]);
    expect(result.skippedCount).toBe(0);
    const popLookups = fetchImpl.mock.calls.filter(([url]) => url.endsWith('/distros/pop/'));
    expect(popLookups).toEqual([['https://api.example.test/v1/distros/pop/']]);
  });

  test('does not copy a generic Ubuntu package to every Pop!_OS release', async () => {
    writePackage('sunshine-ubuntu-any-amd64.deb');
    const fetchImpl = createFetch({
      ...distributions,
      ubuntu: [{name: 'Any Version', slug: 'any-version'}],
    });

    const result = await main({env: createEnvironment(), fetchImpl});

    expect(result.packagePlan.map(({distro}) => distro)).toEqual(['ubuntu']);
  });

  test('does not start uploads if the Pop!_OS catalog lookup fails', async () => {
    writePackage('sunshine-ubuntu-22.04-amd64.deb');
    const execFileSyncImpl = jest.fn();
    const fetchImpl = createFetch({...distributions, pop: new Error('503')});

    await expect(main({
      env: createEnvironment({INPUT_DRY_RUN: 'false'}), execFileSyncImpl, fetchImpl,
    })).rejects.toThrow('Cloudsmith distribution lookup failed for pop: HTTP 503.');
    expect(execFileSyncImpl).not.toHaveBeenCalled();
  });

  test('starts unique distribution lookups together and keeps their results associated', async () => {
    writePackage('a-1.fc44.x86_64.rpm');
    writePackage('b-1.suse.lp156.x86_64.rpm');
    writePackage('c-1.fc44.aarch64.rpm');
    const responses = new Map();
    const fetchImpl = jest.fn((url) => new Promise((resolve) => responses.set(url, resolve)));
    const resultPromise = main({env: createEnvironment(), fetchImpl});

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl).toHaveBeenCalledWith('https://api.cloudsmith.io/v1/distros/fedora/');
    expect(fetchImpl).toHaveBeenCalledWith('https://api.cloudsmith.io/v1/distros/opensuse/');

    // Finish in the opposite order to the package plan.
    responses.get('https://api.cloudsmith.io/v1/distros/opensuse/')({
      ok: true, json: async () => ({versions: distributions.opensuse}),
    });
    responses.get('https://api.cloudsmith.io/v1/distros/fedora/')({
      ok: true, json: async () => ({versions: distributions.fedora}),
    });

    const result = await resultPromise;
    expect(result.packagePlan.map(({distro, release}) => `${distro}/${release}`)).toEqual([
      'fedora/44', 'opensuse/15.6', 'fedora/44',
    ]);
  });

  test('does not upload when a concurrent distribution lookup fails', async () => {
    writePackage('a-1.fc44.x86_64.rpm');
    writePackage('b-1.suse.lp156.x86_64.rpm');
    const fetchImpl = createFetch({
      fedora: new Error('503'),
      opensuse: distributions.opensuse,
    });
    const execFileSyncImpl = jest.fn();

    await expect(main({
      env: createEnvironment({INPUT_DRY_RUN: 'false'}), fetchImpl, execFileSyncImpl,
    })).rejects.toThrow('Cloudsmith distribution lookup failed for fedora: HTTP 503.');

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(execFileSyncImpl).not.toHaveBeenCalled();
  });

  test('routes the Ubuntu 24.04 package to Mint 22 used by Mint 22.3', async () => {
    writePackage('sunshine_1.2.3-1+ubuntu24.04_amd64.deb');
    const fetchImpl = createFetch({
      ...distributions,
      ubuntu: [{name: '24.04 Noble Numbat', slug: 'noble'}],
    });

    const result = await main({env: createEnvironment(), fetchImpl});

    expect(result).toMatchObject({plannedCount: 2, skippedCount: 0});
    expect(result.packagePlan.map(({distro, release}) => `${distro}/${release}`)).toEqual([
      'ubuntu/noble',
      'linuxmint/wilma',
    ]);
    expect(fetchImpl).toHaveBeenCalledWith('https://api.cloudsmith.io/v1/distros/linuxmint/');
  });

  test('keeps a Debian build on its Debian target', async () => {
    writePackage('sunshine_1.2.3-1+debiantrixie_amd64.deb');
    const fetchImpl = createFetch(distributions);

    const result = await main({env: createEnvironment(), fetchImpl});

    expect(result.packagePlan.map(({distro, release}) => `${distro}/${release}`)).toEqual(['debian/trixie']);
    expect(fetchImpl).toHaveBeenCalledWith('https://api.cloudsmith.io/v1/distros/linuxmint/');
    expect(fetchImpl).not.toHaveBeenCalledWith('https://api.cloudsmith.io/v1/distros/pop/');
  });

  test('rejects unmatched filenames in strict mode', async () => {
    writePackage('mystery.deb');
    await expect(main({env: createEnvironment(), fetchImpl: createFetch(distributions)})).rejects.toThrow(
      'Unable to infer a distribution from: mystery.deb.',
    );
  });

  test('rejects unsupported releases in strict mode', async () => {
    writePackage('HelloWorld-1.2.3-1.fc45.x86_64.rpm');
    const env = createEnvironment({INPUT_SKIP_UNSUPPORTED: 'false'});
    await expect(main({env, fetchImpl: createFetch(distributions)})).rejects.toThrow(
      'Cloudsmith does not support the requested releases:',
    );
  });

  test('rejects an empty plan by default and can explicitly allow it', async () => {
    await expect(main({env: createEnvironment(), fetchImpl: createFetch(distributions)})).rejects.toThrow(
      'No supported APK, DEB, or RPM packages were resolved for upload.',
    );

    const result = await main({
      env: createEnvironment({GITHUB_OUTPUT: '', INPUT_FAIL_ON_NO_PACKAGES: 'false'}),
      fetchImpl: createFetch(distributions),
    });
    expect(result).toMatchObject({plannedCount: 0, publishedCount: 0, skippedCount: 0});
  });

  test('requires owner, package path, and repository inputs', async () => {
    const previousOwner = process.env.INPUT_OWNER;
    delete process.env.INPUT_OWNER;
    await expect(main()).rejects.toThrow('Missing required input: owner.');
    if (previousOwner !== undefined) {
      process.env.INPUT_OWNER = previousOwner;
    }

    await expect(main({env: {}})).rejects.toThrow('Missing required input: owner.');
  });
});
