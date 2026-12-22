import api, { route } from "@forge/api";

const DAY_MS = 24 * 60 * 60 * 1000;

async function searchIssues(jql, fields) {
  const response = await api.asUser().requestJira(
    route`/rest/api/3/search/jql?jql=${jql}&maxResults=100&fields=${fields}`
  );
  if (!response.ok) {
    return { error: `Could not read Jira (status ${response.status}). Check the project key.` };
  }
  const data = await response.json();
  return { issues: data.issues || [] };
}

// Returns a list of Confluence page titles that mention the issue key,
// or null if Confluence could not be searched.
async function findConfluencePages(issueKey) {
  try {
    const cql = `type = page AND text ~ "${issueKey}"`;
    const response = await api.asUser().requestConfluence(
      route`/wiki/rest/api/content/search?cql=${cql}&limit=3`,
      { headers: { Accept: "application/json" } }
    );
    if (!response.ok) {
      console.log("Confluence search failed", issueKey, response.status);
      return null;
    }
    const data = await response.json();
    return (data.results || []).map((p) => p.title);
  } catch (e) {
    console.log("Confluence search error", issueKey, String(e));
    return null;
  }
}

function share(list, total) {
  return total === 0 ? 0 : list.length / total;
}

export async function checkSprintReadiness(payload, context) {
  const projectKey = (payload.projectKey || "").toUpperCase();
  const jql = `project = "${projectKey}" AND sprint in openSprints()`;

  const result = await searchIssues(
    jql,
    "summary,status,assignee,priority,issuetype,updated,description"
  );
  if (result.error) return result.error;

  const issues = result.issues;
  if (issues.length === 0) {
    return `No issues found in an active sprint for project ${projectKey}.`;
  }

  const openIssues = issues.filter((i) => i.fields.status.statusCategory.key !== "done");
  const doneCount = issues.length - openIssues.length;
  const doneRatio = doneCount / issues.length;

  if (openIssues.length === 0) {
    return {
      project: projectKey,
      totalIssues: issues.length,
      doneIssues: doneCount,
      readinessScore: 100,
      verdict: "Ship",
      risks: [],
    };
  }

  // Look for Confluence pages that mention each open issue (max 10).
  const checked = openIssues.slice(0, 10);
  const lookups = await Promise.all(checked.map((i) => findConfluencePages(i.key)));
  const docMap = {};
  checked.forEach((issue, idx) => {
    docMap[issue.key] = lookups[idx];
  });
  const confluenceChecked = lookups.some((r) => r !== null);

  const noOwner = [];
  const noDescription = [];
  const noDoc = [];
  const openBugs = [];
  const highPriority = [];
  const stale = [];
  const linkedDocs = [];
  let docChecked = 0;

  for (const issue of openIssues) {
    const f = issue.fields;
    const key = issue.key;

    if (!f.assignee) noOwner.push(key);
    if (!f.description) noDescription.push(key);
    if (f.issuetype.name === "Bug") openBugs.push(key);
    if (f.priority && (f.priority.name === "Highest" || f.priority.name === "High")) {
      highPriority.push(key);
    }
    const daysSinceUpdate = (Date.now() - new Date(f.updated).getTime()) / DAY_MS;
    if (daysSinceUpdate > 5) stale.push(key);

    const pages = docMap[key];
    if (pages) {
      docChecked++;
      if (pages.length === 0) noDoc.push(key);
      else linkedDocs.push(`${key}: ${pages.join(", ")}`);
    }
  }

  const n = openIssues.length;
  const penalty =
    25 * share(noOwner, n) +
    10 * share(noDescription, n) +
    10 * share(noDoc, docChecked) +
    15 * share(openBugs, n) +
    10 * share(highPriority, n) +
    10 * share(stale, n) +
    30 * (1 - doneRatio);

  const score = Math.max(0, Math.round(100 - penalty));

  let verdict = "Ship";
  if (score < 80) verdict = "Risky";
  if (score < 50) verdict = "Don't ship";

  const risks = [];
  if (noOwner.length) risks.push(`${noOwner.length} open issues have no owner: ${noOwner.join(", ")}`);
  if (openBugs.length) risks.push(`${openBugs.length} open bugs: ${openBugs.join(", ")}`);
  if (highPriority.length) risks.push(`${highPriority.length} high-priority issues not done: ${highPriority.join(", ")}`);
  if (stale.length) risks.push(`${stale.length} issues with no activity for over 5 days: ${stale.join(", ")}`);
  if (noDescription.length) risks.push(`${noDescription.length} issues have no description: ${noDescription.join(", ")}`);
  if (noDoc.length) risks.push(`${noDoc.length} issues are not mentioned on any Confluence page: ${noDoc.join(", ")}`);
  risks.push(`Progress: ${doneCount} of ${issues.length} issues are done`);

  return {
    project: projectKey,
    totalIssues: issues.length,
    doneIssues: doneCount,
    readinessScore: score,
    verdict,
    confluenceChecked,
    issuesWithConfluenceDocs: linkedDocs,
    risks,
  };
}

const STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "to", "of", "in", "on", "for", "with", "is", "are", "be",
]);

function toWords(text) {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => (w.length > 1 || /\d/.test(w)) && !STOP_WORDS.has(w))
  );
}

function similarity(setA, setB) {
  if (setA.size === 0 || setB.size === 0) return 0;
  let common = 0;
  for (const w of setA) {
    if (setB.has(w)) common++;
  }
  const union = setA.size + setB.size - common;
  return common / union;
}

export async function findDuplicateIssues(payload, context) {
  const projectKey = (payload.projectKey || "").toUpperCase();
  const jql = `project = "${projectKey}"`;

  const result = await searchIssues(jql, "summary,status");
  if (result.error) return result.error;

  const issues = result.issues;
  if (issues.length < 2) {
    return `Found only ${issues.length} issue(s) for project ${projectKey}.`;
  }

  const words = issues.map((i) => toWords(i.fields.summary));
  const pairs = [];

  for (let a = 0; a < issues.length; a++) {
    for (let b = a + 1; b < issues.length; b++) {
      const score = similarity(words[a], words[b]);
      if (score >= 0.5) {
        pairs.push({
          issueA: `${issues[a].key} "${issues[a].fields.summary}"`,
          issueB: `${issues[b].key} "${issues[b].fields.summary}"`,
          similarityPercent: Math.round(score * 100),
        });
      }
    }
  }

  pairs.sort((x, y) => y.similarityPercent - x.similarityPercent);

  if (pairs.length === 0) {
    return `No likely duplicates found among ${issues.length} issues in ${projectKey}.`;
  }

  return {
    project: projectKey,
    issuesChecked: issues.length,
    duplicatePairs: pairs.slice(0, 10),
  };
}