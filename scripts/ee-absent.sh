# shellcheck shell=bash
# What the open build must not hold, one line each: "<what>::<path>::<extended regex>". Sourced by
# scripts/without-ee.sh, which checks a copy of the tree built without ee/, and by scripts/open-images.sh, which checks
# the self-host's images (the path under /app in the node image; apps/web/dist is the caddy image's /srv/web).
# A stage that moves a feature into ee/ adds its line here and changes nothing else. A line names text the build output
# would hold (a route's path, a screen's words) or text a source folder would hold, for a service with no build output.
# Each regex must match something under ee/src in the full tree (scripts/without-ee.sh checks that before ee/ is
# deleted, and not in ee/test, which records the cloud's whole surface): a line that can match nothing checks nothing.
# shellcheck disable=SC2034 # read by the scripts that source this file
ABSENT=(
  "the Plan section::apps/web/dist::plan/limits|/billing/manage"
  "the ad sources' sync::apps/worker/src::googleads\.googleapis\.com|api\.ads\.openai\.com|graph\.facebook\.com"
  "the ad sources' connect::apps/api/src::api\.ads\.openai\.com|dialog/oauth|auth/adwords"
  "the revenue sources' sync::apps/worker/src::api\.stripe\.com|/json/2/|admin/oauth/access_token|revenue_redactions"
  "the revenue sources' connect::apps/api/src::api\.stripe\.com|/json/2/|admin/oauth/access_token"
  "the run tools::apps/mcp/src::registerTool\\(\"(set_runner_consent|start_run|post_finding|suggest_memory|finish_run)\"|Allow schedules"
  "the schedule and runner routes::apps/api/src::/runner/consent|/skills/:skillId/schedule"
  "the worker's run jobs::apps/worker/src::fireDue|watchRuns|runnerChanged"
  "the runner::packages/db/src::FIRES_PER_ROUTINE_HOUR|FIRES_PER_ACCOUNT_HOUR|PULL_MISSED_AFTER_MS"
  "the routine::packages/platform/src::FIRE_WORDS|ROUTINES_URL|RUNNER_PROMPT"
  "the Allow schedules page::apps/web/dist::runner/consent|runner/quick"
  "the Shopify app's routes::apps/api/src::x-shopify-hmac-sha256|/api/shopify/"
  "the Shopify app's token calls::packages/platform/src::admin/oauth/access_token"
  "the Shopify app's page::apps/web/dist::na_shopify_state|/api/shopify/|shopify/code"
  "the stack connectors' rows::packages/core/src::mcp\.klaviyo\.com|mcp\.gorgias\.com"
  "the stack connectors' rule in the API::apps/api/src::connectorFeature|STACK_CONNECTORS"
  "the stack connectors' rule in the MCP server::apps/mcp/src::connectorFeature|STACK_CONNECTORS"
  "the survey's files::packages/tracker/dist::data-nextanalytica-survey|__naQ"
  "the survey's routes::apps/api/src::SET survey_at|Say whether the survey is on"
  "the survey line::apps/web/dist::Your site asks after each conversion|Your site no longer asks"
  "the survey tool::apps/mcp/src::registerTool\\(\"set_survey\"|switch the survey"
  "the survey tool's words::packages/data/src::set_survey"
)
