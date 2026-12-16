const { realpathSync } = require('node:fs');
const { loadOrganizations } = require('../org_sync/config.js');

/**
 * Repository auditing script for GitHub Actions
 * This script fetches all repositories in an organization and runs various audits on them.
 */

const { mapConcurrent } = require('../org_sync/concurrency.js');

const maxConcurrentReads = 3;

/**
 * Validate repository description
 * @param {Object} repo - Repository object
 * @param {boolean} allowEmptyDescription - Allow empty descriptions
 * @returns {Array} Array of issue strings
 */
function validateDescription(repo, allowEmptyDescription = false) {
  const issues = [];

  // Check if the description exists
  if (repo.description) {
    // Ensure the description does not begin or end with whitespace
    if (repo.description !== repo.description.trim()) {
      issues.push('Description contains leading or trailing whitespace');
    }

    // Ensure the description ends with a period
    if (!repo.description.endsWith('.')) {
      issues.push('Description does not end with a period');
    }

    // Ensure the description is not too short
    if (repo.description.length < 10) {
      issues.push('Description is too short (less than 10 characters)');
    }
  } else if (!allowEmptyDescription) {
    issues.push('Missing description');
  }

  return issues;
}

/**
 * Validate repository settings
 * @param {Object} repo - Repository object
 * @param {boolean} isMirror - Whether a configured mirror topic matches the repository
 * @returns {Array} Array of issue strings
 */
function validateSettings(repo, isMirror) {
  const issues = [];

  if (isMirror) {
    if (repo.has_issues !== false) {
      issues.push('Issues should be disabled for mirrors');
    }
    if (repo.has_pull_requests !== false) {
      issues.push('Pull requests should be disabled for mirrors');
    }
  } else if (!repo.has_issues) {
    issues.push('Issues are disabled');
  }

  return issues;
}

/**
 * Validate merge types
 * @param {Object} repo - Repository object
 * @param {string} allowMergeCommit - Expected merge commit setting
 * @param {string} allowSquashMerge - Expected squash merge setting
 * @param {string} allowRebaseMerge - Expected rebase merge setting
 * @returns {Array} Array of issue strings
 */
function validateMergeTypes(repo, allowMergeCommit, allowSquashMerge, allowRebaseMerge) {
  const issues = [];

  // Check merge commit setting
  if (allowMergeCommit === 'disabled' && repo.allow_merge_commit) {
    issues.push('Merge commits should be disabled');
  } else if (allowMergeCommit === 'enabled' && !repo.allow_merge_commit) {
    issues.push('Merge commits should be enabled');
  }

  // Check squash merge setting
  if (allowSquashMerge === 'disabled' && repo.allow_squash_merge) {
    issues.push('Squash merge should be disabled');
  } else if (allowSquashMerge === 'enabled' && !repo.allow_squash_merge) {
    issues.push('Squash merge should be enabled');
  }

  // Check rebase merge setting
  if (allowRebaseMerge === 'disabled' && repo.allow_rebase_merge) {
    issues.push('Rebase merge should be disabled');
  } else if (allowRebaseMerge === 'enabled' && !repo.allow_rebase_merge) {
    issues.push('Rebase merge should be enabled');
  }

  return issues;
}

/**
 * Validate discussions configuration
 * @param {Object} repo - Repository object
 * @param {string} checkDiscussions - Discussion check mode ('org', 'repo', or 'off')
 * @param {string} orgDiscussionsRepo - Name of the org discussions repository
 * @returns {Array} Array of issue strings
 */
function validateDiscussions(repo, checkDiscussions, orgDiscussionsRepo) {
  const issues = [];

  if (checkDiscussions === 'org') {
    // Using org-wide discussions, repo discussions should be disabled
    // Exception: the designated org discussions repo is allowed to have discussions
    if (repo.has_discussions && repo.name !== orgDiscussionsRepo) {
      issues.push('Repository discussions should be disabled (using org-wide discussions)');
    }
  } else if (checkDiscussions === 'repo') {
    // Using repo discussions, every repo should have discussions enabled
    if (!repo.has_discussions) {
      issues.push('Repository discussions should be enabled');
    }
  }

  return issues;
}

/**
 * Validate community health files
 * @param {Object} repo - Repository object
 * @param {boolean} checkReadme - Whether to check for README
 * @param {boolean} checkLicense - Whether to check for LICENSE
 * @param {boolean} checkCodeOfConduct - Whether to check for CODE_OF_CONDUCT
 * @param {boolean} checkContributing - Whether to check for CONTRIBUTING
 * @param {boolean} checkSecurity - Whether to check for SECURITY
 * @param {boolean} checkSponsors - Whether to check for sponsors
 * @returns {Array} Array of issue strings
 */
function validateCommunityFiles(repo, checkReadme, checkLicense, checkCodeOfConduct, checkContributing, checkSecurity, checkSponsors) {
  const issues = [];

  if (checkReadme && !repo.has_readme) {
    issues.push('Missing README file');
  }

  if (checkLicense && !repo.has_license) {
    issues.push('Missing LICENSE file');
  }

  if (checkCodeOfConduct && !repo.has_code_of_conduct) {
    issues.push('Missing CODE_OF_CONDUCT file');
  }

  if (checkContributing && !repo.has_contributing) {
    issues.push('Missing CONTRIBUTING file');
  }

  if (checkSecurity && !repo.has_security_policy) {
    issues.push('Missing SECURITY policy');
  }

  if (checkSponsors && !repo.has_sponsors) {
    issues.push('Sponsors not activated');
  }

  return issues;
}

/**
 * Report failures for a given check
 * @param {Object} core - GitHub Actions core object
 * @param {string} checkName - Name of the check being performed
 * @param {Array} failures - Array of failure objects with repo, html_url, and issues properties
 * @param {string} icon - Icon to display for failures (default: '❌')
 */
function reportFailures(core, checkName, failures, icon = '❌') {
  if (failures.length > 0) {
    for (const failure of failures) {
      console.log(`${icon} ${failure.repo}:`);
      for (const issue of failure.issues) {
        console.log(`   - ${issue}`);
      }
      console.log(`   URL: ${failure.html_url}\n`);
    }
    core.setFailed(`${failures.length} ${checkName} check(s) failed. See logs above for details.`);
  } else {
    console.log(`\n✅ All ${checkName} checks passed!`);
  }
}

/**
 * Run an audit check on all repositories
 * @param {Object} core - GitHub Actions core object
 * @param {Array} repos - Array of repository objects
 * @param {string} checkName - Name of the check being performed
 * @param {Function} validationFn - Function that returns issues or a promise of issues for a repository
 * @param {number} concurrency - Maximum number of validations to run at the same time
 */
async function runAudit(core, repos, checkName, validationFn, concurrency = maxConcurrentReads) {
  const failures = [];

  console.log(`=== Checking ${checkName} ===\n`);

  const results = await mapConcurrent(repos, concurrency, async repo => ({
    repo, issues: await validationFn(repo)
  }));
  for (const { repo, issues } of results) {
    if (issues.length > 0) {
      failures.push({
        repo: repo.name,
        html_url: repo.html_url,
        issues: issues
      });
    } else {
      console.log(`✅ ${repo.name}`);
    }
  }

  reportFailures(core, checkName, failures);
}

const forkPrApprovalRoute = '/repos/{owner}/{repo}/actions/permissions/fork-pr-contributor-approval';
const preventRedirects = { fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }) };
const defaultForkPrApproval = 'all_external_contributors';
const forkPrApprovalPolicies = new Set([
  'first_time_contributors_new_to_github', 'first_time_contributors', defaultForkPrApproval
]);

async function readForkPrApproval(github, options) {
  const { data } = await github.request(`GET ${forkPrApprovalRoute}`, options);
  const policy = data?.approval_policy;
  if (!forkPrApprovalPolicies.has(policy)) throw new Error('GitHub returned an unknown approval policy');
  return policy;
}

async function validateForkPrApproval(github, owner, repo, expectedPolicy, enforce) {
  const options = {
    owner,
    repo: repo.name,
    // A repository transfer or rename can redirect the REST endpoint.
    request: preventRedirects
  };

  try {
    const current = await readForkPrApproval(github, options);
    if (current === expectedPolicy) return [];
    if (!enforce) return [`Expected ${expectedPolicy}, found ${current}`];

    await github.request(`PUT ${forkPrApprovalRoute}`, { ...options, approval_policy: expectedPolicy });
    const saved = await readForkPrApproval(github, options);
    if (saved !== expectedPolicy) return [`Expected ${expectedPolicy} after update, found ${saved}`];

    console.log(`Updated ${owner}/${repo.name} from ${current} to ${saved}`);
    return [];
  } catch (error) {
    return [`Could not verify fork pull request approvals: ${error.message}`];
  }
}

/**
 * Check if a file exists in a repository
 * @param {Object} github - GitHub API object
 * @param {string} owner - Owner name
 * @param {string} repo - Repository name
 * @param {string} path - File path
 * @returns {Promise<boolean>} Whether the file exists
 */
async function checkFileExists(github, owner, repo, path) {
  try {
    await github.rest.repos.getContent({
      owner: owner,
      repo: repo,
      path: path
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Check if README file exists in repository
 * @param {Object} github - GitHub API object
 * @param {string} owner - Owner name
 * @param {string} repo - Repository name
 * @returns {Promise<boolean>} Whether README exists
 */
async function checkReadmeExists(github, owner, repo) {
  const readmeVariants = ['README.md', 'README', 'README.rst', 'README.txt'];
  const readmeLocations = ['', '.github/', 'docs/'];

  for (const location of readmeLocations) {
    for (const variant of readmeVariants) {
      const exists = await checkFileExists(github, owner, repo, `${location}${variant}`);
      if (exists) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Check if LICENSE file exists in repository
 * @param {Object} github - GitHub API object
 * @param {string} owner - Owner name
 * @param {string} repo - Repository name
 * @returns {Promise<boolean>} Whether LICENSE exists
 */
async function checkLicenseExists(github, owner, repo) {
  const licenseVariants = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENSE.TXT', 'COPYING', 'COPYING.md'];
  const licenseLocations = ['', '.github/', 'docs/'];

  for (const location of licenseLocations) {
    for (const variant of licenseVariants) {
      const exists = await checkFileExists(github, owner, repo, `${location}${variant}`);
      if (exists) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Check if FUNDING.yml exists in repository or organization
 * @param {Object} github - GitHub API object
 * @param {string} owner - Owner name
 * @param {string} repo - Repository name
 * @returns {Promise<boolean>} Whether FUNDING.yml exists
 */
async function checkFundingExists(github, owner, repo) {
  const fundingPaths = ['.github/FUNDING.yml', 'FUNDING.yml'];

  for (const path of fundingPaths) {
    const exists = await checkFileExists(github, owner, repo, path);
    if (exists) {
      return true;
    }
  }
  return false;
}

/**
 * Fetch detailed repository information
 * @param {Object} github - GitHub API object
 * @param {string} owner - Owner name
 * @param {Object} repo - Basic repository object
 * @param {Object} orgCommunityHealth - Organization-level community health files
 * @param {boolean} orgHasFunding - Whether org has FUNDING.yml
 * @param {boolean} alreadyDetailed - Whether repo was retrieved individually
 * @returns {Promise<Object|null>} Detailed repository object or null if error
 */
async function fetchRepositoryDetails(github, owner, repo, orgCommunityHealth, orgHasFunding, alreadyDetailed) {
  try {
    const fullRepo = alreadyDetailed ? repo : (await github.rest.repos.get({ owner, repo: repo.name })).data;

    // Fetch community health files
    let communityHealth = {
      has_readme: false,
      has_license: false,
      has_code_of_conduct: false,
      has_contributing: false,
      has_security_policy: false
    };

    // Skip community health check for forks as GitHub API doesn't support it
    // Instead, forks inherit from org-level
    if (fullRepo.fork) {
      // Forks inherit org-level community health files (except README and LICENSE - check if fork has them)
      const has_readme = await checkReadmeExists(github, owner, repo.name);
      const has_license = await checkLicenseExists(github, owner, repo.name);

      communityHealth = {
        has_readme: has_readme,
        has_license: has_license,
        has_code_of_conduct: orgCommunityHealth.has_code_of_conduct,
        has_contributing: orgCommunityHealth.has_contributing,
        has_security_policy: orgCommunityHealth.has_security_policy
      };
    } else {
      try {
        const { data: health } = await github.rest.repos.getCommunityProfileMetrics({
          owner: owner,
          repo: repo.name
        });

        communityHealth = {
          has_readme: health.files?.readme !== null,
          has_license: health.files?.license !== null,
          has_code_of_conduct: health.files?.code_of_conduct !== null,
          has_contributing: health.files?.contributing !== null,
          has_security_policy: health.files?.security !== null
        };
      } catch (error) {
        // Community health API might fail, continue with defaults
        console.log(`⚠️  Could not fetch community health for ${repo.name}: ${error.message}`);
      }

      // For non-forks, merge with org-level (org-level provides fallback)
      communityHealth = {
        has_readme: communityHealth.has_readme,
        has_license: communityHealth.has_license,
        has_code_of_conduct: communityHealth.has_code_of_conduct || orgCommunityHealth.has_code_of_conduct,
        has_contributing: communityHealth.has_contributing || orgCommunityHealth.has_contributing,
        has_security_policy: communityHealth.has_security_policy || orgCommunityHealth.has_security_policy
      };
    }

    // Check if sponsors are activated (via FUNDING.yml)
    // Check repo-level first, then consider org-level
    const repoHasFunding = await checkFundingExists(github, owner, repo.name);
    const has_sponsors = repoHasFunding || orgHasFunding;

    return {
      name: fullRepo.name,
      description: fullRepo.description || '',
      html_url: fullRepo.html_url,
      has_issues: fullRepo.has_issues,
      has_pull_requests: fullRepo.has_pull_requests,
      topics: fullRepo.topics ?? [],
      has_wiki: fullRepo.has_wiki,
      has_pages: fullRepo.has_pages,
      allow_merge_commit: fullRepo.allow_merge_commit,
      allow_squash_merge: fullRepo.allow_squash_merge,
      allow_rebase_merge: fullRepo.allow_rebase_merge,
      has_discussions: fullRepo.has_discussions,
      ...communityHealth,
      has_sponsors: has_sponsors
    };
  } catch (error) {
    console.log(`⚠️  Could not fetch details for ${repo.name}: ${error.message}`);
    return null;
  }
}

/**
 * List repositories from an organization or user
 * @param {Object} github - GitHub API object
 * @param {string} owner - Organization or username
 * @returns {Promise<Array>} Array of repository objects
 */
async function listRepositories(github, owner) {
  // Try to fetch as org first, fall back to user repos
  try {
    const opts = github.rest.repos.listForOrg.endpoint.merge({
      org: owner,
      per_page: 100
    });
    return await github.paginate(opts);
  } catch (error) {
    if (error.status !== 404) throw error;
  }
  console.log('Not an organization, trying as user...\n');
  const options = github.rest.repos.listForUser.endpoint.merge({ username: owner, per_page: 100 });
  return github.paginate(options);
}

/** Fetch exact repository targets without listing the owner's other repositories. */
async function fetchNamedRepositories(github, owner, repositoryNames) {
  return mapConcurrent(repositoryNames, maxConcurrentReads, async repo => {
    const fullName = `${owner}/${repo}`;
    try {
      const { data } = await github.rest.repos.get({ owner, repo, request: preventRedirects });
      if (data.full_name?.toLowerCase() !== fullName.toLowerCase()) throw new Error('Repository identity changed');
      return data;
    } catch (error) {
      throw new Error(`${fullName}: ${error.message}`, { cause: error });
    }
  });
}

async function fetchRepositories(github, owner, repositoryNames, { includeArchived, includeForked, includePrivate, excludedRepos }) {
  console.log('=== Fetching Repositories ===\n');
  console.log(`Organization/User: ${owner}`);
  console.log(`Include Archived: ${includeArchived}`);
  console.log(`Include Forked: ${includeForked}`);
  console.log(`Include Private: ${includePrivate}`);
  console.log(`Excluded Repos: ${excludedRepos.length > 0 ? excludedRepos.join(', ') : 'None'}\n`);

  const allRepos = repositoryNames
    ? await fetchNamedRepositories(github, owner, repositoryNames)
    : await listRepositories(github, owner);

  // Apply filters
  let repos = allRepos;

  // Filter archived repos
  if (!includeArchived) {
    repos = repos.filter(repo => !repo.archived);
  }

  // Filter forked repos
  if (!includeForked) {
    repos = repos.filter(repo => !repo.fork);
  }

  // Filter private repos
  if (!includePrivate) {
    repos = repos.filter(repo => !repo.private);
  }

  // Filter excluded repos
  if (excludedRepos.length > 0) {
    repos = repos.filter(repo => !excludedRepos.includes(repo.name));
  }

  console.log(`Found ${repos.length} repositories to audit (${allRepos.length} total)\n`);
  return repos;
}

async function fetchDetailedRepositories(github, owner, repos, alreadyDetailed) {
  // Check if org-level .github repo exists with FUNDING.yml
  const orgHasFunding = await checkFundingExists(github, owner, '.github');
  if (orgHasFunding) {
    console.log('✅ Organization has FUNDING.yml in .github repo\n');
  } else {
    console.log('ℹ️  No organization-level FUNDING.yml found\n');
  }

  // Check if org-level .github repo exists with community health files
  let orgCommunityHealth = {
    has_readme: false,
    has_license: false,
    has_code_of_conduct: false,
    has_contributing: false,
    has_security_policy: false
  };

  try {
    const { data: orgHealth } = await github.rest.repos.getCommunityProfileMetrics({
      owner: owner,
      repo: '.github'
    });

    orgCommunityHealth = {
      has_readme: orgHealth.files?.readme !== null,
      has_license: orgHealth.files?.license !== null,
      has_code_of_conduct: orgHealth.files?.code_of_conduct !== null,
      has_contributing: orgHealth.files?.contributing !== null,
      has_security_policy: orgHealth.files?.security !== null
    };

    if (orgCommunityHealth.has_license || orgCommunityHealth.has_code_of_conduct ||
        orgCommunityHealth.has_contributing || orgCommunityHealth.has_security_policy) {
      console.log('✅ Organization has community health files in .github repo\n');
    }
  } catch {
    // No org-level community health files
    console.log('ℹ️  No organization-level community health files found\n');
  }

  // Fetch detailed information for each repository
  console.log('Fetching detailed repository information...\n');
  const detailedRepos = await Promise.all(
    repos.map(async (repo) => {
      return fetchRepositoryDetails(github, owner, repo, orgCommunityHealth, orgHasFunding, alreadyDetailed);
    })
  );

  // Filter out any repos that could not be fetched
  return detailedRepos.filter(repo => repo !== null);
}

/** Run all enabled checks for one owner. */
async function auditOwner(github, core, { owner: githubOrg, repositoryNames }, forkPrApproval) {
  const includeArchived = process.env.INPUT_INCLUDE_ARCHIVED.toLowerCase() === 'true';
  const includeForked = process.env.INPUT_INCLUDE_FORKED.toLowerCase() === 'true';
  const includePrivate = process.env.INPUT_INCLUDE_PRIVATE.toLowerCase() === 'true';
  const excludedRepos = process.env.INPUT_EXCLUDED_REPOS
    .split(',')
    .map(repo => repo.trim())
    .filter(repo => repo.length > 0);
  const enforceForkPrApproval = process.env.INPUT_ENFORCE_FORK_PR_APPROVAL?.toLowerCase() === 'true';
  const checkDescription = process.env.INPUT_CHECK_DESCRIPTION.toLowerCase() === 'true';
  const allowEmptyDescription = process.env.INPUT_ALLOW_EMPTY_DESCRIPTION.toLowerCase() === 'true';
  const checkSettings = process.env.INPUT_CHECK_SETTINGS.toLowerCase() === 'true';
  const checkMergeTypes = process.env.INPUT_CHECK_MERGE_TYPES.toLowerCase() === 'true';
  const allowMergeCommit = process.env.INPUT_ALLOW_MERGE_COMMIT.toLowerCase();
  const allowSquashMerge = process.env.INPUT_ALLOW_SQUASH_MERGE.toLowerCase();
  const allowRebaseMerge = process.env.INPUT_ALLOW_REBASE_MERGE.toLowerCase();
  const checkDiscussions = process.env.INPUT_CHECK_DISCUSSIONS.toLowerCase();
  const orgDiscussionsRepo = process.env.INPUT_ORG_DISCUSSIONS_REPO || '.github';
  const [discussionsOwner, discussionsRepo] = orgDiscussionsRepo.includes('/')
    ? orgDiscussionsRepo.split('/')
    : [githubOrg, orgDiscussionsRepo];
  const checkCommunityFiles = process.env.INPUT_CHECK_COMMUNITY_FILES.toLowerCase() === 'true';
  const checkMirrorCommunityFiles = process.env.INPUT_CHECK_MIRROR_COMMUNITY_FILES?.toLowerCase() !== 'false';
  const mirrorTopics = new Set((process.env.INPUT_MIRROR_TOPICS ?? '')
    .split(',')
    .map(topic => topic.trim().toLowerCase())
    .filter(Boolean));
  const isMirror = repo => repo.topics.some(topic => mirrorTopics.has(topic));
  const checkReadme = process.env.INPUT_CHECK_README.toLowerCase() === 'true';
  const checkLicense = process.env.INPUT_CHECK_LICENSE.toLowerCase() === 'true';
  const checkCodeOfConduct = process.env.INPUT_CHECK_CODE_OF_CONDUCT.toLowerCase() === 'true';
  const checkContributing = process.env.INPUT_CHECK_CONTRIBUTING.toLowerCase() === 'true';
  const checkSecurity = process.env.INPUT_CHECK_SECURITY.toLowerCase() === 'true';
  const checkSponsors = process.env.INPUT_CHECK_SPONSORS.toLowerCase() === 'true';

  // Start the audit process
  console.log(`=== Repository Audit for ${githubOrg} ===\n`);

  // Fetch repositories
  let repositories;
  try {
    const discovered = await fetchRepositories(github, githubOrg, repositoryNames, {
      includeArchived, includeForked, includePrivate, excludedRepos
    });
    if (forkPrApproval !== 'disabled') {
      const activePublicRepos = discovered.filter(repo => !repo.archived && repo.visibility === 'public');
      await runAudit(core, activePublicRepos, 'Fork Pull Request Approval',
        repo => validateForkPrApproval(github, githubOrg, repo, forkPrApproval, enforceForkPrApproval),
        enforceForkPrApproval ? 1 : maxConcurrentReads);
    }
    repositories = await fetchDetailedRepositories(github, githubOrg, discovered, Boolean(repositoryNames));
  } catch (error) {
    core.setFailed(`Failed to fetch repositories for ${githubOrg}: ${error.message}`);
    return;
  }

  // Run audits
  if (checkDescription) {
    await runAudit(core, repositories, 'Description', (repo) => validateDescription(repo, allowEmptyDescription));
  }

  if (checkSettings) {
    await runAudit(core, repositories, 'Settings', repo => validateSettings(repo, isMirror(repo)));
  }

  if (checkMergeTypes) {
    await runAudit(core, repositories, 'Merge Types', (repo) => validateMergeTypes(repo, allowMergeCommit, allowSquashMerge, allowRebaseMerge));
  }

  const checkOrgDiscussions = discussionsOwner.toLowerCase() === githubOrg.toLowerCase();
  if (checkDiscussions === 'repo' || (checkDiscussions === 'org' && checkOrgDiscussions)) {
    await runAudit(core, repositories, 'Discussions', repo => validateDiscussions(repo, checkDiscussions, discussionsRepo));
  }

  if (checkCommunityFiles) {
    const communityRepos = checkMirrorCommunityFiles ? repositories : repositories.filter(repo => !isMirror(repo));
    await runAudit(core, communityRepos, 'Community Health Files', repo =>
      validateCommunityFiles(repo, checkReadme, checkLicense, checkCodeOfConduct, checkContributing, checkSecurity, checkSponsors));
  }
}

function isQualifiedRepository(name) {
  return /^[a-z\d][a-z\d-]*\/[\w.-]+$/i.test(name) && !['.', '..'].includes(name.split('/')[1]);
}

/** Resolve one audit scope and group exact repository targets by owner. */
function resolveAuditTargets(env, defaultOwner) {
  const githubOrg = env.INPUT_GITHUB_ORG?.trim();
  const organizationsFile = env.INPUT_ORGANIZATIONS_FILE?.trim();
  const repositories = env.INPUT_REPOSITORIES?.trim();
  if ([githubOrg, organizationsFile, repositories].filter(Boolean).length > 1) {
    throw new Error('Specify only one of githubOrg, organizationsFile, or repositories');
  }
  if (organizationsFile) {
    const workspace = realpathSync(env.GITHUB_WORKSPACE || '.');
    return loadOrganizations(workspace, organizationsFile).map(owner => ({ owner }));
  }
  if (!repositories) return [{ owner: githubOrg || defaultOwner }];

  const owners = new Map();
  const seen = new Set();
  for (const value of repositories.split(',')) {
    const fullName = value.trim();
    if (!isQualifiedRepository(fullName)) throw new Error('repositories must be a comma-separated list of owner/repo names');
    const key = fullName.toLowerCase();
    if (seen.has(key)) throw new Error(`Duplicate repository: ${fullName}`);
    seen.add(key);

    const [owner, repo] = fullName.split('/');
    const ownerKey = owner.toLowerCase();
    if (!owners.has(ownerKey)) owners.set(ownerKey, { owner, repositoryNames: [] });
    owners.get(ownerKey).repositoryNames.push(repo);
  }
  return [...owners.values()];
}

/** Resolve the configured scope and audit each owner independently. */
async function auditRepositories({ github, context, core }) {
  const forkPrApproval = (process.env.INPUT_FORK_PR_APPROVAL || defaultForkPrApproval).toLowerCase();
  if (forkPrApproval !== 'disabled' && !forkPrApprovalPolicies.has(forkPrApproval)) {
    core.setFailed(`forkPrApproval must be one of: disabled, ${[...forkPrApprovalPolicies].join(', ')}`);
    return;
  }
  const orgDiscussionsRepo = process.env.INPUT_ORG_DISCUSSIONS_REPO;
  if (orgDiscussionsRepo?.includes('/') && !isQualifiedRepository(orgDiscussionsRepo)) {
    core.setFailed('orgDiscussionsRepo must be a repository name or owner/repo');
    return;
  }

  let targets;
  try {
    targets = resolveAuditTargets(process.env, context.repo.owner);
  } catch (error) {
    core.setFailed(`Invalid audit scope: ${error.message}`);
    return;
  }
  // Keep each owner's logs together and serialize policy writes across owners.
  await mapConcurrent(targets, 1, target => auditOwner(github, core, target, forkPrApproval));
}

module.exports = auditRepositories;
