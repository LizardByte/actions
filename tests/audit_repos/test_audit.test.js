/**
 * Unit tests for audit.js
 * @jest-environment node
 */

import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  jest,
  describe,
  test,
  expect,
  beforeEach,
  afterEach,
} from '@jest/globals';

// Mock the GitHub Actions core, context, and GitHub objects
const mockCore = {
  setFailed: jest.fn(),
};

const mockContext = {
  repo: {
    owner: 'test-org',
  },
};

const mockGithub = {
  rest: {
    repos: {
      listForOrg: {
        endpoint: {
          merge: jest.fn(),
        },
      },
      listForUser: {
        endpoint: {
          merge: jest.fn(),
        },
      },
      get: jest.fn(),
      getContent: jest.fn(),
      getCommunityProfileMetrics: jest.fn(),
    },
  },
  paginate: jest.fn(),
  request: jest.fn(),
};

// Mock console methods
const originalConsoleLog = console.log;
let consoleOutput = [];

// Helper function to create a standard repository data object
function createRepoData(overrides = {}) {
  return {
    name: 'repo1',
    description: 'Valid description.',
    html_url: 'https://github.com/test-org/repo1',
    has_issues: true,
    fork: false,
    allow_merge_commit: false,
    allow_squash_merge: true,
    allow_rebase_merge: false,
    has_discussions: false,
    ...overrides,
  };
}

// Helper function to create a standard repository list item
function createRepoListItem(overrides = {}) {
  return {
    name: 'repo1',
    archived: false,
    fork: false,
    private: false,
    visibility: 'public',
    ...overrides,
  };
}

// Helper function to setup standard mocks for a successful test
function setupStandardMocks(repoData = {}, communityFiles = {}, repoListItem = {}) {
  mockGithub.rest.repos.listForOrg.endpoint.merge.mockReturnValue({});
  mockGithub.paginate.mockResolvedValue([createRepoListItem(repoListItem)]);
  mockGithub.rest.repos.get.mockResolvedValue({ data: createRepoData(repoData) });
  mockGithub.rest.repos.getCommunityProfileMetrics.mockResolvedValue({
    data: { files: communityFiles },
  });
  const notFoundError = new Error('Not Found');
  notFoundError.status = 404;
  mockGithub.rest.repos.getContent.mockRejectedValue(notFoundError);
}

// Helper function to run audit and check for success
async function expectAuditSuccess(checkName) {
  await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });
  expect(mockCore.setFailed).not.toHaveBeenCalled();
  if (checkName) {
    expect(consoleOutput.some(line => line.includes(`✅ All ${checkName} checks passed!`))).toBe(true);
  }
}

// Helper function to run audit and check for failure
async function expectAuditFailure(expectedMessage) {
  await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });
  expect(mockCore.setFailed).toHaveBeenCalled();
  if (expectedMessage) {
    expect(consoleOutput.some(line => line.includes(expectedMessage))).toBe(true);
  }
}

// Helper function to setup mocks for repository filtering tests
function setupFilteringMocks(repoList) {
  mockGithub.rest.repos.listForOrg.endpoint.merge.mockReturnValue({});
  mockGithub.paginate.mockResolvedValue(repoList);
  mockGithub.rest.repos.get.mockResolvedValue({ data: createRepoData() });
  mockGithub.rest.repos.getCommunityProfileMetrics.mockResolvedValue({ data: { files: {} } });
  const notFoundError = new Error('Not Found');
  notFoundError.status = 404;
  mockGithub.rest.repos.getContent.mockRejectedValue(notFoundError);
}

// Helper function to setup mocks for forked repository tests
function setupForkedRepoMocks(repoName = 'forked-repo') {
  mockGithub.rest.repos.listForOrg.endpoint.merge.mockReturnValue({});
  mockGithub.paginate.mockResolvedValue([
    createRepoListItem({ name: repoName, fork: true }),
  ]);
  mockGithub.rest.repos.get.mockResolvedValue({
    data: createRepoData({ name: repoName, fork: true }),
  });
  const notFoundError = new Error('Not Found');
  notFoundError.status = 404;
  mockGithub.rest.repos.getCommunityProfileMetrics.mockRejectedValueOnce(notFoundError);
}

beforeEach(() => {
  // Reset mocks before each test
  jest.clearAllMocks();
  consoleOutput = [];
  console.log = jest.fn((...args) => {
    consoleOutput.push(args.join(' '));
  });

  // Set default environment variables
  process.env.INPUT_GITHUB_ORG = 'test-org';
  delete process.env.INPUT_ORGANIZATIONS_FILE;
  delete process.env.INPUT_REPOSITORIES;
  process.env.INPUT_INCLUDE_ARCHIVED = 'false';
  process.env.INPUT_INCLUDE_FORKED = 'false';
  process.env.INPUT_INCLUDE_PRIVATE = 'false';
  process.env.INPUT_EXCLUDED_REPOS = '';
  process.env.INPUT_FORK_PR_APPROVAL = 'disabled';
  process.env.INPUT_ENFORCE_FORK_PR_APPROVAL = 'false';
  process.env.INPUT_CHECK_DESCRIPTION = 'true';
  process.env.INPUT_ALLOW_EMPTY_DESCRIPTION = 'false';
  process.env.INPUT_CHECK_SETTINGS = 'false';
  process.env.INPUT_CHECK_MERGE_TYPES = 'false';
  process.env.INPUT_ALLOW_MERGE_COMMIT = 'disabled';
  process.env.INPUT_ALLOW_SQUASH_MERGE = 'enabled';
  process.env.INPUT_ALLOW_REBASE_MERGE = 'disabled';
  process.env.INPUT_CHECK_DISCUSSIONS = 'off';
  process.env.INPUT_ORG_DISCUSSIONS_REPO = '.github';
  process.env.INPUT_CHECK_COMMUNITY_FILES = 'false';
  delete process.env.INPUT_CHECK_MIRROR_COMMUNITY_FILES;
  delete process.env.INPUT_MIRROR_TOPICS;
  process.env.INPUT_CHECK_README = 'false';
  process.env.INPUT_CHECK_LICENSE = 'false';
  process.env.INPUT_CHECK_CODE_OF_CONDUCT = 'false';
  process.env.INPUT_CHECK_CONTRIBUTING = 'false';
  process.env.INPUT_CHECK_SECURITY = 'false';
  process.env.INPUT_CHECK_SPONSORS = 'false';
});

afterEach(() => {
  console.log = originalConsoleLog;
});

// Import the module after setting up mocks
const auditRepositories = require('../../actions/audit_repos/audit.js');

describe('Audit Repositories', () => {
  describe('Description Validation', () => {
    test('should pass when description is valid', async () => {
      setupStandardMocks({ description: 'This is a valid description.' });
      await expectAuditSuccess('Description');
    });

    test('should fail when description is missing', async () => {
      setupStandardMocks({ description: null });
      await expectAuditFailure('Missing description');
    });

    test('should pass when description is missing but allowEmptyDescription is true', async () => {
      process.env.INPUT_ALLOW_EMPTY_DESCRIPTION = 'true';
      setupStandardMocks({ description: null });
      await expectAuditSuccess('Description');
    });

    test('should pass when description is empty string but allowEmptyDescription is true', async () => {
      process.env.INPUT_ALLOW_EMPTY_DESCRIPTION = 'true';
      setupStandardMocks({ description: '' });
      await expectAuditSuccess('Description');
    });

    test('should fail when description does not end with period', async () => {
      setupStandardMocks({ description: 'This is a description without period' });
      await expectAuditFailure('Description does not end with a period');
    });

    test('should fail when description does not end with period even with allowEmptyDescription', async () => {
      process.env.INPUT_ALLOW_EMPTY_DESCRIPTION = 'true';
      setupStandardMocks({ description: 'This is a description without period' });
      await expectAuditFailure('Description does not end with a period');
    });

    test('should fail when description has leading/trailing whitespace', async () => {
      setupStandardMocks({ description: '  This description has whitespace.  ' });
      await expectAuditFailure('Description contains leading or trailing whitespace');
    });

    test('should fail when description is too short', async () => {
      setupStandardMocks({ description: 'Short.' });
      await expectAuditFailure('Description is too short');
    });
  });

  describe('Settings Validation', () => {
    beforeEach(() => {
      process.env.INPUT_CHECK_DESCRIPTION = 'false';
      process.env.INPUT_CHECK_SETTINGS = 'true';
    });

    test('should pass when issues are enabled', async () => {
      setupStandardMocks({ has_issues: true });
      await expectAuditSuccess('Settings');
    });

    test('should fail when issues are disabled', async () => {
      setupStandardMocks({ has_issues: false });
      await expectAuditFailure('Issues are disabled');
    });
  });

  describe('Mirror repository policy', () => {
    beforeEach(() => {
      process.env.INPUT_MIRROR_TOPICS = ' gitlab-mirror, BITBUCKET-MIRROR ';
      process.env.INPUT_CHECK_SETTINGS = 'true';
    });

    test('accepts disabled Issues and Pull Requests on a matching mirror', async () => {
      setupStandardMocks({ topics: ['bitbucket-mirror'], has_issues: false, has_pull_requests: false });

      await expectAuditSuccess('Settings');
    });

    test('reports both enabled features on a matching mirror', async () => {
      setupStandardMocks({ topics: ['gitlab-mirror'], has_issues: true, has_pull_requests: true });

      await expectAuditFailure('Issues should be disabled for mirrors');

      expect(consoleOutput.join('\n')).toContain('Pull requests should be disabled for mirrors');
    });

    test('requires disabled Issues even when Pull Requests are already disabled', async () => {
      setupStandardMocks({ topics: ['gitlab-mirror'], has_issues: true, has_pull_requests: false });

      await expectAuditFailure('Issues should be disabled for mirrors');

      expect(consoleOutput.join('\n')).not.toContain('Pull requests should be disabled for mirrors');
    });

    test.each([['true', 2], ['false', 1]])(
      'checks community files for mirrors when checkMirrorCommunityFiles is %s', async (checkMirrors, failures) => {
        process.env.INPUT_CHECK_COMMUNITY_FILES = 'true';
        process.env.INPUT_CHECK_MIRROR_COMMUNITY_FILES = checkMirrors;
        process.env.INPUT_CHECK_README = 'true';
        setupFilteringMocks(['mirror', 'project'].map(name => createRepoListItem({ name })));
        mockGithub.rest.repos.get
          .mockResolvedValueOnce({ data: createRepoData({
            name: 'mirror', topics: ['gitlab-mirror'], has_issues: false, has_pull_requests: false
          }) })
          .mockResolvedValueOnce({ data: createRepoData({ name: 'project', topics: ['project'] }) });
        mockGithub.rest.repos.getCommunityProfileMetrics.mockResolvedValue({ data: { files: { readme: null } } });

        await expectAuditFailure('Missing README file');

        expect(mockCore.setFailed).toHaveBeenCalledTimes(1);
        expect(mockCore.setFailed).toHaveBeenCalledWith(expect.stringContaining(
          `${failures} Community Health Files check(s) failed`));
      }
    );
  });

  describe('Fork Pull Request Workflow Approvals', () => {
    const policyRoute = '/repos/{owner}/{repo}/actions/permissions/fork-pr-contributor-approval';
    const desiredPolicy = 'all_external_contributors';
    const weakerPolicy = 'first_time_contributors';

    beforeEach(() => {
      mockGithub.request.mockReset();
      process.env.INPUT_GITHUB_ORG = 'project-org';
    });

    test('can skip the approval check', async () => {
      setupStandardMocks();

      await expectAuditSuccess('Description');

      expect(mockGithub.request).not.toHaveBeenCalled();
    });

    test('defaults to auditing the all-external-contributors policy without writing it', async () => {
      delete process.env.INPUT_FORK_PR_APPROVAL;
      delete process.env.INPUT_ENFORCE_FORK_PR_APPROVAL;
      setupStandardMocks();
      mockGithub.request.mockResolvedValue({ data: { approval_policy: weakerPolicy } });

      await expectAuditFailure(`Expected ${desiredPolicy}, found ${weakerPolicy}`);

      expect(mockGithub.request).toHaveBeenCalledTimes(1);
      expect(mockGithub.request).toHaveBeenCalledWith(`GET ${policyRoute}`, expect.objectContaining({
        owner: 'project-org', repo: 'repo1'
      }));
    });

    test('rejects redirected approval requests before making any policy changes', async () => {
      process.env.INPUT_FORK_PR_APPROVAL = desiredPolicy;
      process.env.INPUT_ENFORCE_FORK_PR_APPROVAL = 'true';
      setupStandardMocks();
      const url = 'https://api.github.com/repos/project-org/repo1/actions/permissions/fork-pr-contributor-approval';
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Unexpected redirect'));
      mockGithub.request.mockImplementation((_route, { request }) =>
        request.fetch(url, { method: 'GET', redirect: 'follow' }));

      try {
        await expectAuditFailure('Could not verify fork pull request approvals: Unexpected redirect');

        expect(fetchSpy).toHaveBeenCalledWith(url, { method: 'GET', redirect: 'error' });
        expect(mockGithub.request).toHaveBeenCalledTimes(1);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    test('reports an unknown approval policy before making any policy changes', async () => {
      process.env.INPUT_FORK_PR_APPROVAL = desiredPolicy;
      process.env.INPUT_ENFORCE_FORK_PR_APPROVAL = 'true';
      setupStandardMocks();
      mockGithub.request.mockResolvedValue({ data: { approval_policy: 'unexpected_policy' } });

      await expectAuditFailure('GitHub returned an unknown approval policy');

      expect(mockGithub.request).toHaveBeenCalledTimes(1);
      expect(mockGithub.request).toHaveBeenCalledWith(`GET ${policyRoute}`, expect.any(Object));
    });

    test.each([weakerPolicy, 'first_time_contributors_new_to_github'])('enforces the selected policy %s', async policy => {
      process.env.INPUT_FORK_PR_APPROVAL = policy;
      process.env.INPUT_ENFORCE_FORK_PR_APPROVAL = 'true';
      setupStandardMocks();
      mockGithub.request
        .mockResolvedValueOnce({ data: { approval_policy: desiredPolicy } })
        .mockResolvedValueOnce({ status: 204 })
        .mockResolvedValueOnce({ data: { approval_policy: policy } });

      await expectAuditSuccess('Fork Pull Request Approval');

      expect(mockGithub.request).toHaveBeenNthCalledWith(2, `PUT ${policyRoute}`, expect.objectContaining({
        owner: 'project-org', repo: 'repo1', approval_policy: policy
      }));
    });

    test('rejects an unsupported approval policy before discovering repositories', async () => {
      process.env.INPUT_FORK_PR_APPROVAL = 'unsupported';

      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });

      expect(mockCore.setFailed).toHaveBeenCalledWith(expect.stringContaining('forkPrApproval must be one of:'));
      expect(mockGithub.paginate).not.toHaveBeenCalled();
    });

    test('corrects and verifies only drifted active public repositories', async () => {
      process.env.INPUT_FORK_PR_APPROVAL = desiredPolicy;
      process.env.INPUT_ENFORCE_FORK_PR_APPROVAL = 'true';
      process.env.INPUT_INCLUDE_ARCHIVED = 'true';
      process.env.INPUT_INCLUDE_PRIVATE = 'true';
      process.env.INPUT_INCLUDE_FORKED = 'true';
      process.env.INPUT_EXCLUDED_REPOS = 'excluded';
      setupFilteringMocks([
        createRepoListItem({ name: 'compliant' }),
        createRepoListItem({ name: 'fork', fork: true }),
        createRepoListItem({ name: 'archived', archived: true }),
        createRepoListItem({ name: 'private', private: true, visibility: 'private' }),
        createRepoListItem({ name: 'internal', private: true, visibility: 'internal' }),
        createRepoListItem({ name: 'excluded' })
      ]);
      mockGithub.request
        .mockResolvedValueOnce({ data: { approval_policy: desiredPolicy } })
        .mockResolvedValueOnce({ data: { approval_policy: weakerPolicy } })
        .mockResolvedValueOnce({ status: 204 })
        .mockResolvedValueOnce({ data: { approval_policy: desiredPolicy } });

      await expectAuditSuccess('Fork Pull Request Approval');

      expect(mockGithub.request.mock.calls.map(([route, { owner, repo, approval_policy }]) =>
        [route, owner, repo, approval_policy])).toEqual([
        [`GET ${policyRoute}`, 'project-org', 'compliant', undefined],
        [`GET ${policyRoute}`, 'project-org', 'fork', undefined],
        [`PUT ${policyRoute}`, 'project-org', 'fork', desiredPolicy],
        [`GET ${policyRoute}`, 'project-org', 'fork', undefined]
      ]);
    });

    test('fails inaccessible and unverified policies and continues with the remaining repositories', async () => {
      process.env.INPUT_FORK_PR_APPROVAL = desiredPolicy;
      process.env.INPUT_ENFORCE_FORK_PR_APPROVAL = 'true';
      setupFilteringMocks(['inaccessible', 'unchanged', 'compliant'].map(name => createRepoListItem({ name })));
      mockGithub.request
        .mockRejectedValueOnce(new Error('Forbidden'))
        .mockResolvedValueOnce({ data: { approval_policy: weakerPolicy } })
        .mockResolvedValueOnce({ status: 204 })
        .mockResolvedValueOnce({ data: { approval_policy: weakerPolicy } })
        .mockResolvedValueOnce({ data: { approval_policy: desiredPolicy } });

      await expectAuditFailure('Could not verify fork pull request approvals: Forbidden');

      expect(consoleOutput.some(line => line.includes(`Expected ${desiredPolicy} after update, found ${weakerPolicy}`))).toBe(true);
      expect(mockCore.setFailed).toHaveBeenCalledWith('2 Fork Pull Request Approval check(s) failed. See logs above for details.');
      expect(mockGithub.request).toHaveBeenLastCalledWith(`GET ${policyRoute}`, expect.objectContaining({ repo: 'compliant' }));
    });
  });

  describe('Merge Types Validation', () => {
    beforeEach(() => {
      process.env.INPUT_CHECK_DESCRIPTION = 'false';
      process.env.INPUT_CHECK_MERGE_TYPES = 'true';
    });

    test('should pass when merge settings match configuration', async () => {
      setupStandardMocks();
      await expectAuditSuccess('Merge Types');
    });

    test('should fail when merge commit should be disabled but is enabled', async () => {
      setupStandardMocks({ allow_merge_commit: true });
      await expectAuditFailure('Merge commits should be disabled');
    });

    test('should fail when merge commit should be enabled but is disabled', async () => {
      process.env.INPUT_ALLOW_MERGE_COMMIT = 'enabled';
      setupStandardMocks({ allow_merge_commit: false });
      await expectAuditFailure('Merge commits should be enabled');
    });

    test('should fail when squash merge should be disabled but is enabled', async () => {
      process.env.INPUT_ALLOW_SQUASH_MERGE = 'disabled';
      setupStandardMocks({ allow_squash_merge: true });
      await expectAuditFailure('Squash merge should be disabled');
    });

    test('should fail when squash merge should be enabled but is disabled', async () => {
      process.env.INPUT_ALLOW_SQUASH_MERGE = 'enabled';
      setupStandardMocks({ allow_squash_merge: false });
      await expectAuditFailure('Squash merge should be enabled');
    });

    test('should fail when rebase merge should be disabled but is enabled', async () => {
      process.env.INPUT_ALLOW_REBASE_MERGE = 'enabled';
      setupStandardMocks({ allow_rebase_merge: false });
      await expectAuditFailure('Rebase merge should be enabled');
    });

    test('should fail when rebase merge should be enabled but is disabled', async () => {
      process.env.INPUT_ALLOW_REBASE_MERGE = 'disabled';
      setupStandardMocks({ allow_rebase_merge: true });
      await expectAuditFailure('Rebase merge should be disabled');
    });
  });

  describe('Discussions Validation', () => {
    beforeEach(() => {
      process.env.INPUT_CHECK_DESCRIPTION = 'false';
      process.env.INPUT_CHECK_DISCUSSIONS = 'org';
    });

    test('should pass when repo discussions are disabled for org-wide discussions', async () => {
      setupStandardMocks({ has_discussions: false });
      await expectAuditSuccess('Discussions');
    });

    test('should fail when repo discussions are enabled but should be disabled', async () => {
      setupStandardMocks({ has_discussions: true });
      await expectAuditFailure('Repository discussions should be disabled');
    });

    test('should allow discussions on the org discussions repo', async () => {
      setupStandardMocks(
        { name: '.github', has_discussions: true },
        {},
        { name: '.github' }
      );
      await expectAuditSuccess();
    });

    test('should pass when repo discussions are enabled for repo-wide discussions', async () => {
      process.env.INPUT_CHECK_DISCUSSIONS = 'repo';
      setupStandardMocks({ has_discussions: true });
      await expectAuditSuccess('Discussions');
    });

    test('should fail when repo discussions are disabled but should be enabled', async () => {
      process.env.INPUT_CHECK_DISCUSSIONS = 'repo';
      setupStandardMocks({ has_discussions: false });
      await expectAuditFailure('Repository discussions should be enabled');
    });
  });

  describe('Community Files Validation', () => {
    beforeEach(() => {
      process.env.INPUT_CHECK_DESCRIPTION = 'false';
      process.env.INPUT_CHECK_COMMUNITY_FILES = 'true';
      process.env.INPUT_CHECK_README = 'true';
      process.env.INPUT_CHECK_LICENSE = 'true';
      process.env.INPUT_CHECK_CODE_OF_CONDUCT = 'true';
      process.env.INPUT_CHECK_CONTRIBUTING = 'true';
      process.env.INPUT_CHECK_SECURITY = 'true';
      process.env.INPUT_CHECK_SPONSORS = 'true';
    });

    test('should pass when all community files exist', async () => {
      const communityFiles = {
        readme: { name: 'README.md' },
        license: { name: 'LICENSE' },
        code_of_conduct: { name: 'CODE_OF_CONDUCT.md' },
        contributing: { name: 'CONTRIBUTING.md' },
        security: { name: 'SECURITY.md' },
      };
      setupStandardMocks({}, communityFiles);
      mockGithub.rest.repos.getContent.mockResolvedValue({ data: {} });
      await expectAuditSuccess('Community Health Files');
    });

    test('should fail when community files are missing', async () => {
      const communityFiles = {
        readme: null,
        license: null,
        code_of_conduct: null,
        contributing: null,
        security: null,
      };
      setupStandardMocks({}, communityFiles);
      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });

      expect(mockCore.setFailed).toHaveBeenCalled();
      expect(consoleOutput.some(line => line.includes('Missing README file'))).toBe(true);
      expect(consoleOutput.some(line => line.includes('Missing LICENSE file'))).toBe(true);
      expect(consoleOutput.some(line => line.includes('Missing CODE_OF_CONDUCT file'))).toBe(true);
      expect(consoleOutput.some(line => line.includes('Missing CONTRIBUTING file'))).toBe(true);
      expect(consoleOutput.some(line => line.includes('Missing SECURITY policy'))).toBe(true);
      expect(consoleOutput.some(line => line.includes('Sponsors not activated'))).toBe(true);
    });
  });

  describe('Repository Filtering', () => {
    beforeEach(() => {
      process.env.INPUT_CHECK_DESCRIPTION = 'false';
    });

    test('should filter out archived repositories when not included', async () => {
      setupFilteringMocks([
        createRepoListItem({ name: 'repo1', archived: false }),
        createRepoListItem({ name: 'repo2', archived: true }),
      ]);

      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });
      expect(mockGithub.rest.repos.get).toHaveBeenCalledTimes(1);
    });

    test('should include archived repositories when requested', async () => {
      process.env.INPUT_INCLUDE_ARCHIVED = 'true';
      setupStandardMocks({}, {}, { archived: true });
      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });
      expect(mockGithub.rest.repos.get).toHaveBeenCalledTimes(1);
    });

    test('should filter out forked repositories when not included', async () => {
      setupFilteringMocks([
        createRepoListItem({ name: 'repo1', fork: false }),
        createRepoListItem({ name: 'repo2', fork: true }),
      ]);

      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });
      expect(mockGithub.rest.repos.get).toHaveBeenCalledTimes(1);
    });

    test('should include private repositories when requested', async () => {
      process.env.INPUT_INCLUDE_PRIVATE = 'true';
      setupStandardMocks({}, {}, { private: true });
      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });
      expect(mockGithub.rest.repos.get).toHaveBeenCalledTimes(1);
    });

    test('should filter out excluded repositories', async () => {
      process.env.INPUT_EXCLUDED_REPOS = 'repo2, repo3';
      setupFilteringMocks([
        createRepoListItem({ name: 'repo1' }),
        createRepoListItem({ name: 'repo2' }),
        createRepoListItem({ name: 'repo3' }),
      ]);

      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });
      expect(mockGithub.rest.repos.get).toHaveBeenCalledTimes(1);
    });
  });

  describe('Audit scope selection', () => {
    beforeEach(() => {
      delete process.env.INPUT_GITHUB_ORG;
    });

    test('uses the checkout registry and scopes org discussions to the configured owner', async () => {
      const savedWorkspace = process.env.GITHUB_WORKSPACE;
      const directory = mkdtempSync(join(tmpdir(), 'audit-registries-'));
      const registry = join(directory, 'organizations.json');
      try {
        writeFileSync(registry, JSON.stringify(['Source', 'Project']));
        process.env.GITHUB_WORKSPACE = directory;
        process.env.INPUT_ORGANIZATIONS_FILE = 'organizations.json';
        process.env.INPUT_CHECK_DISCUSSIONS = 'org';
        process.env.INPUT_ORG_DISCUSSIONS_REPO = 'Source/community';
        setupStandardMocks();
        mockGithub.rest.repos.listForOrg.endpoint.merge.mockImplementation(options => options);
        mockGithub.paginate
          .mockResolvedValueOnce([createRepoListItem({ name: 'community' })])
          .mockResolvedValueOnce([createRepoListItem({ name: 'support' })]);
        mockGithub.rest.repos.get.mockImplementation(async ({ repo }) => ({
          data: createRepoData({ name: repo, has_discussions: true })
        }));

        await expectAuditSuccess('Discussions');

        expect(mockGithub.paginate.mock.calls).toEqual([[{ org: 'Source', per_page: 100 }],
          [{ org: 'Project', per_page: 100 }]]);
        expect(mockGithub.rest.repos.get.mock.calls).toEqual([[{ owner: 'Source', repo: 'community' }],
          [{ owner: 'Project', repo: 'support' }]]);
      } finally {
        if (savedWorkspace === undefined) delete process.env.GITHUB_WORKSPACE;
        else process.env.GITHUB_WORKSPACE = savedWorkspace;
        rmSync(registry, { force: true });
        rmdirSync(directory);
      }
    });

    test('fetches only exact targets and applies repository filters using their metadata', async () => {
      process.env.INPUT_REPOSITORIES = 'Source/shared, source/archived, Project/shared';
      setupStandardMocks();
      mockGithub.rest.repos.get.mockImplementation(async ({ owner, repo }) => ({
        data: createRepoData({
          ...createRepoListItem({ name: repo, archived: repo === 'archived' }),
          full_name: `${owner}/${repo}`
        })
      }));

      await expectAuditSuccess('Description');

      expect(mockGithub.paginate).not.toHaveBeenCalled();
      expect(mockGithub.rest.repos.get.mock.calls.map(([{ owner, repo }]) => [owner, repo])).toEqual([
        ['Source', 'shared'], ['Source', 'archived'], ['Project', 'shared']
      ]);
      expect(consoleOutput.filter(line => line === '✅ shared')).toHaveLength(2);
      expect(consoleOutput).not.toContain('✅ archived');
    });

    test('reports a missing exact target and continues with the other owners', async () => {
      process.env.INPUT_REPOSITORIES = 'Source/missing, Project/available';
      setupStandardMocks();
      mockGithub.rest.repos.get
        .mockRejectedValueOnce(new Error('Not Found'))
        .mockResolvedValueOnce({ data: createRepoData({ name: 'available', full_name: 'Project/available' }) });

      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });

      expect(mockCore.setFailed).toHaveBeenCalledWith('Failed to fetch repositories for Source: Source/missing: Not Found');
      expect(consoleOutput).toContain('✅ available');
    });

    test('rejects an exact target whose identity has changed', async () => {
      process.env.INPUT_REPOSITORIES = 'Source/shared';
      process.env.INPUT_FORK_PR_APPROVAL = 'all_external_contributors';
      process.env.INPUT_ENFORCE_FORK_PR_APPROVAL = 'true';
      setupStandardMocks();
      mockGithub.rest.repos.get.mockResolvedValueOnce({
        data: createRepoData({ name: 'shared', full_name: 'Other/shared' })
      });

      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });

      expect(mockCore.setFailed).toHaveBeenCalledWith(
        'Failed to fetch repositories for Source: Source/shared: Repository identity changed');
      expect(mockGithub.request).not.toHaveBeenCalled();
    });

    test('reports a missing registry when the workspace is unset', async () => {
      const savedWorkspace = process.env.GITHUB_WORKSPACE;
      delete process.env.GITHUB_WORKSPACE;
      process.env.INPUT_ORGANIZATIONS_FILE = '__missing_audit_registry__.json';

      try {
        await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });

        expect(mockCore.setFailed).toHaveBeenCalledWith(expect.stringMatching(/Invalid audit scope:.*ENOENT/));
        expect(mockGithub.paginate).not.toHaveBeenCalled();
      } finally {
        if (savedWorkspace !== undefined) process.env.GITHUB_WORKSPACE = savedWorkspace;
      }
    });

    test('rejects an invalid qualified Discussions repository before discovery', async () => {
      process.env.INPUT_CHECK_DISCUSSIONS = 'org';
      process.env.INPUT_ORG_DISCUSSIONS_REPO = 'Source/../community';
      process.env.INPUT_REPOSITORIES = 'Source/shared';

      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });

      expect(mockCore.setFailed).toHaveBeenCalledWith('orgDiscussionsRepo must be a repository name or owner/repo');
      expect(mockGithub.paginate).not.toHaveBeenCalled();
      expect(mockGithub.rest.repos.get).not.toHaveBeenCalled();
    });

    test('rejects ambiguous scopes before making API calls', async () => {
      process.env.INPUT_GITHUB_ORG = 'Source';
      process.env.INPUT_REPOSITORIES = 'Project/shared';

      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });

      expect(mockCore.setFailed).toHaveBeenCalledWith(expect.stringContaining('Specify only one of'));
      expect(mockGithub.paginate).not.toHaveBeenCalled();
      expect(mockGithub.rest.repos.get).not.toHaveBeenCalled();
    });

    test.each(['unqualified', 'Source/..', 'Source/shared, source/Shared'])('rejects invalid target list %s', async value => {
      process.env.INPUT_REPOSITORIES = value;

      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });

      expect(mockCore.setFailed).toHaveBeenCalledWith(expect.stringContaining('Invalid audit scope'));
      expect(mockGithub.rest.repos.get).not.toHaveBeenCalled();
    });
  });

  describe('Default Fallback Values', () => {
    beforeEach(() => {
      delete process.env.INPUT_GITHUB_ORG;
      delete process.env.INPUT_ORG_DISCUSSIONS_REPO;
      process.env.INPUT_CHECK_DESCRIPTION = 'false';
      process.env.INPUT_CHECK_SETTINGS = 'false';
      process.env.INPUT_CHECK_MERGE_TYPES = 'false';
      process.env.INPUT_CHECK_DISCUSSIONS = 'off';
      process.env.INPUT_CHECK_COMMUNITY_FILES = 'false';
      process.env.INPUT_INCLUDE_ARCHIVED = 'false';
      process.env.INPUT_INCLUDE_FORKED = 'false';
      process.env.INPUT_INCLUDE_PRIVATE = 'false';
      process.env.INPUT_EXCLUDED_REPOS = '';
      process.env.INPUT_ALLOW_MERGE_COMMIT = 'disabled';
      process.env.INPUT_ALLOW_SQUASH_MERGE = 'enabled';
      process.env.INPUT_ALLOW_REBASE_MERGE = 'disabled';
      process.env.INPUT_CHECK_README = 'false';
      process.env.INPUT_CHECK_LICENSE = 'false';
      process.env.INPUT_CHECK_CODE_OF_CONDUCT = 'false';
      process.env.INPUT_CHECK_CONTRIBUTING = 'false';
      process.env.INPUT_CHECK_SECURITY = 'false';
      process.env.INPUT_CHECK_SPONSORS = 'false';
    });

    test('should use context.repo.owner when INPUT_GITHUB_ORG is not set', async () => {
      setupStandardMocks();
      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });
      expect(mockGithub.paginate).toHaveBeenCalled();
    });

    test('should use .github as default org discussions repo', async () => {
      process.env.INPUT_CHECK_DISCUSSIONS = 'org';
      setupStandardMocks(
        { name: '.github', has_discussions: true },
        {},
        { name: '.github' }
      );
      await expectAuditSuccess();
    });
  });

  describe('Fork Handling', () => {
    beforeEach(() => {
      process.env.INPUT_CHECK_DESCRIPTION = 'false';
      process.env.INPUT_CHECK_COMMUNITY_FILES = 'true';
      process.env.INPUT_CHECK_README = 'true';
      process.env.INPUT_CHECK_LICENSE = 'true';
      process.env.INPUT_INCLUDE_FORKED = 'true';
    });

    test('should check README and LICENSE for forked repos', async () => {
      setupForkedRepoMocks();
      let getContentCallCount = 0;
      mockGithub.rest.repos.getContent.mockImplementation(() => {
        getContentCallCount++;
        const notFoundError = new Error('Not Found');
        notFoundError.status = 404;
        if (getContentCallCount === 1) return Promise.reject(notFoundError); // org FUNDING.yml
        if (getContentCallCount === 2) return Promise.resolve({ data: {} }); // README.md found
        return Promise.reject(notFoundError); // LICENSE not found
      });

      await expectAuditFailure('Missing LICENSE file');
    });

    test('accepts LICENSE.TXT on a fork', async () => {
      setupForkedRepoMocks('extract-xiso');
      const notFound = Object.assign(new Error('Not Found'), { status: 404 });
      mockGithub.rest.repos.getContent.mockImplementation(({ repo, path }) => {
        if (repo === 'extract-xiso' && ['README.md', 'LICENSE.TXT'].includes(path)) {
          return Promise.resolve({ data: {} });
        }
        return Promise.reject(notFound);
      });

      await expectAuditSuccess('Community Health Files');

      expect(mockGithub.rest.repos.getContent).toHaveBeenCalledWith(expect.objectContaining({ path: 'LICENSE.TXT' }));
    });
  });

  describe('File Existence Checks', () => {
    beforeEach(() => {
      process.env.INPUT_CHECK_DESCRIPTION = 'false';
      process.env.INPUT_CHECK_COMMUNITY_FILES = 'true';
      process.env.INPUT_CHECK_README = 'true';
      process.env.INPUT_CHECK_LICENSE = 'true';
      process.env.INPUT_CHECK_SPONSORS = 'false';
      process.env.INPUT_INCLUDE_FORKED = 'true';
    });

    test('should find README in alternate locations', async () => {
      setupForkedRepoMocks();
      let getContentCallCount = 0;
      mockGithub.rest.repos.getContent.mockImplementation(() => {
        getContentCallCount++;
        const notFoundError = new Error('Not Found');
        notFoundError.status = 404;
        if (getContentCallCount === 1) return Promise.reject(notFoundError); // org FUNDING.yml
        if (getContentCallCount >= 2 && getContentCallCount <= 5) return Promise.reject(notFoundError); // README variants
        if (getContentCallCount === 6) return Promise.resolve({ data: {} }); // .github/README.md found
        if (getContentCallCount === 7) return Promise.resolve({ data: {} }); // LICENSE found
        return Promise.reject(notFoundError); // repo FUNDING.yml
      });

      await expectAuditSuccess();
    });

    test('should handle repo fetch errors gracefully', async () => {
      mockGithub.rest.repos.listForOrg.endpoint.merge.mockReturnValue({});
      mockGithub.paginate.mockResolvedValue([
        createRepoListItem({ name: 'repo1' }),
        createRepoListItem({ name: 'repo2' }),
      ]);

      let getCallCount = 0;
      mockGithub.rest.repos.get.mockImplementation(() => {
        getCallCount++;
        if (getCallCount === 1) return Promise.reject(new Error('Repository access denied'));
        return Promise.resolve({ data: createRepoData({ name: 'repo2' }) });
      });

      mockGithub.rest.repos.getCommunityProfileMetrics.mockResolvedValue({ data: { files: {} } });
      const notFoundError = new Error('Not Found');
      notFoundError.status = 404;
      mockGithub.rest.repos.getContent.mockRejectedValue(notFoundError);

      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });
      expect(consoleOutput.some(line => line.includes('⚠️  Could not fetch details for repo1'))).toBe(true);
      expect(mockCore.setFailed).not.toHaveBeenCalled();
    });
  });

  describe('Error Handling', () => {
    test('should handle API errors gracefully', async () => {
      mockGithub.rest.repos.listForOrg.endpoint.merge.mockReturnValue({});
      mockGithub.paginate.mockRejectedValue(new Error('API Error'));

      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });
      expect(mockCore.setFailed).toHaveBeenCalledWith(
        expect.stringContaining('Failed to fetch repositories')
      );
    });

    test('should fallback to user repos when org fetch fails with 404', async () => {
      const orgError = new Error('Not Found');
      orgError.status = 404;

      setupStandardMocks();
      mockGithub.paginate
        .mockRejectedValueOnce(orgError)
        .mockResolvedValueOnce([createRepoListItem()]);

      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });
      expect(consoleOutput.some(line => line.includes('Not an organization, trying as user'))).toBe(true);
      expect(mockGithub.rest.repos.listForUser.endpoint.merge).toHaveBeenCalled();
    });

    test('should handle community health API errors gracefully', async () => {
      process.env.INPUT_CHECK_COMMUNITY_FILES = 'true';
      process.env.INPUT_CHECK_README = 'true';

      setupStandardMocks();
      const notFoundError = new Error('Not Found');
      notFoundError.status = 404;
      const apiError = new Error('API rate limit exceeded');
      mockGithub.rest.repos.getCommunityProfileMetrics
        .mockRejectedValueOnce(notFoundError)
        .mockRejectedValueOnce(apiError);

      await auditRepositories({ github: mockGithub, context: mockContext, core: mockCore });
      expect(consoleOutput.some(line => line.includes('⚠️  Could not fetch community health for repo1'))).toBe(true);
      expect(mockCore.setFailed).toHaveBeenCalled();
    });
  });
});
