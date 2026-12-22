# Release Readiness Agent

A Forge app with a Rovo agent that tells a team whether a Jira sprint is safe to ship.
Built for Atlassian Codegeist 2026.

## What it does
- Reads the active sprint from Jira and searches Confluence for pages that mention each open issue.
- Returns a readiness score (0-100), a verdict (Ship / Risky / Don't ship) and grouped risks.
- Finds likely duplicate issues in a project.

## Built with
Atlassian Forge, Rovo agent, Jira REST API, Confluence REST API, JavaScript (Node.js)

## Try it
1. Install the app from the installation link given in the Devpost submission onto a site with Jira, Confluence and Rovo.
2. Create a Scrum space with a started sprint and a few issues.
3. Open Rovo chat, pick "Release Readiness Agent (Jira)" and ask: "Is project <KEY> ready to ship?"
4. Ask: "Find duplicate issues in project <KEY>".

## Run locally
    npm install
    forge deploy -e development
    forge install --upgrade

## Privacy
The app reads Jira and Confluence data only when a user asks. It does not store any data.