#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "[ci] installing dependencies"
npm ci
npm ci --prefix development

echo "[ci] validating development center"
npm run check --prefix development

echo "[ci] validating portable organization showcase"
node scripts/build-showcase-review.mjs
node --test scripts/showcase-review.test.js scripts/showcase-offline-compat.test.js scripts/showcase-photo-layout.test.js scripts/showcase-audiovisual-player.test.js scripts/organization-showcase-static.test.js

echo "[ci] syntax check"
for script in scripts/*.sh; do
  bash -n "$script"
done
node --test scripts/pr-validation-workflow.test.js scripts/mysql-isolation.test.js scripts/development-migration-boundary.test.js scripts/provision-banner-storage.test.js
node --check scripts/map-bridge-configure.js
node --test scripts/map-bridge-configure.test.js scripts/map-bridge-configure-workflow.test.js
node --check scripts/moderation-access-check.js
node --test scripts/moderation-access-check.test.js
node --check server.js
node --check private-development-uploads.js
node --test private-development-uploads.test.js
node --check public/shell/page-transitions.js
node --check public/features/discussion/publish.js
node --check public/features/discussion/post-reader.js
node --check public/features/discussion/post-reward.js
node --test backend/github-updates.test.js backend/github-code.test.js
node --test scripts/session-restore.test.js
node --test scripts/registration-whitelist-page.test.js
node --check public/shell/request-runtime.js
npm run test:ui-foundation
node --check public/shell/typography-preferences.js
node --check public/shell/ui-state.js
npm run test:ui-components
node --check public/features/surveys/surveys-common.js
npm run test:ui-page-migration
node --check public/shell/mobile-shell.js
node --check public/features/profile/mobile-personal.js
test -s public/shell/desktop-elegant.css
node --test backend/weekly-digest.test.js backend/mailer.test.js
node --test backend/initialize-once.test.js scripts/static-response.test.js
node --check backend/server.js
node --test backend/moderation-production.test.js scripts/moderation-notice.test.js
node --test backend/moderation-settings.test.js backend/moderation-settings-router.test.js backend/moderation-endpoint.test.js scripts/moderation-settings-page.test.js
npm run test:moderation-automation
node --test backend/discussion-moderation.test.js backend/moderation-attachments.test.js backend/moderation-integration.test.js backend/moderation-privacy.test.js backend/moderation-privacy.integration.test.js scripts/moderation-page.test.js
node --test backend/moderation-ai-client.test.js backend/moderation-ai-test.test.js
node --test backend/moderation-policy.test.js backend/moderation-policy-decision.test.js backend/moderation-audit.test.js scripts/moderation-policy-regression.test.js
node --test backend/development-integration.test.js backend/platform-authority.test.js backend/shared-admin-authority.test.js backend/achievement-source.test.js
node --check backend/background-tasks.js
node --check backend/workbench-schedule-planner.js
node --test backend/background-tasks.test.js
for script in public/shell/*.js public/features/*/*.js public/shared/*.js; do
  node --check "$script"
done
node --test scripts/workbench-calendar.test.js
node --test backend/ranch-bicycle-refund.test.js
node --check public/features/auth/auth.js
node --check public/features/auth/auth-challenge.js
node --check public/features/labs/wien-oscillator-model.js
node --check backend/registration-guard.js
node --check public/shell/typography.js
node --check public/features/course/course-map.js
node --check public/features/knowledge/knowledge.js
node --check public/features/knowledge/knowledge-history.js
node --check public/features/knowledge/markdown-editor.js
node --check public/features/world/world.js
node --check backend/circuits.js
node --check backend/circuit-assistant.js
node --check backend/circuit-recognition.js
node --check backend/circuit-recognition-layout.js
node --check public/features/circuit/circuit-layout.js
node --check backend/circuit-examples.js
node --check public/features/circuit/circuit-default-examples.js
node --check public/features/circuit/circuit-discussion.js
node --check public/features/circuit/circuit-engine.js
node --check public/features/circuit/circuit-plot.js
node --check public/features/circuit/circuit-workbench.js
node --check public/features/circuit/circuit-report.js
node --check public/features/circuit/circuit-waveform-import.js
node --check backend/circuit-workbench.js
node --check public/features/circuit/circuit-plot-controls.js
node --check public/features/circuit/circuit-annotations.js
node --check public/features/circuit/circuit-annotation-controls.js
node --check public/features/circuit/circuit-worker.js
node --check public/features/circuit/circuit-renderer.js
node --check public/features/circuit/circuit-wiring.js
node --check public/features/circuit/circuit-viewport.js
node --check public/features/circuit/circuit.js
node --check public/features/circuit/circuit-recognition.js
node --check public/features/circuit/circuit-ai-actions.js
node --check public/features/circuit/circuit-assistant.js
node --check public/features/circuit/circuit-agent.js
node --check public/features/circuit/circuit-chat.js
node --check public/features/max/max-reasoning.js
node --check public/features/max/max-artifacts.js
node --test scripts/max-artifacts.test.js
node --check public/features/max/max-models.js
node --check public/features/max/max-images.js
node --check public/features/max/max-files.js
node --check public/features/max/max-file-preview.js
node --check public/features/max/max-document-reader.js
node --test backend/max-documents.test.js backend/max-file-process.test.js scripts/max-document-reader.test.js
node --check services/document-converter/server.js
node --check public/shell/site-search.js
node --check public/shell/mobile-shell.js
node --check public/features/profile/mobile-personal.js
node --check public/features/max/max-composer.js
node --test backend/max-file-uploads.test.js scripts/max-file-preview.test.js backend/agent-routing.test.js backend/max-files.test.js backend/site-search.test.js backend/agent-site.test.js scripts/max-viewport.test.js
node --check backend/ai-models.js
node --test backend/ai-models.test.js
node --check backend/max-images.js
node --test backend/max-images.test.js backend/max-image-access.test.js
node --check public/features/circuit/circuit-parameter-popover.js
node --check public/features/circuit/circuit-embeds.js
node --check public/features/circuit/circuit-embed.js
node --check public/features/discussion/discussion-previews.js
node --check backend/discussion-preview.js
node --check backend/discussion-interactions.js
node --check backend/agent-circuits.js

echo "[ci] course map tests"
npm run test:course-maps

echo "[ci] circuit engine, references and storage tests"
npm run test:circuits

echo "[ci] public page tests"
npm run test:public-pages
npm run test:code-lab
python3 services/language-lab/test_worker.py

echo "[ci] authentication and typography preferences tests"
npm run test:auth
npm run test:privacy-policy
npm run test:teacher-accounts
npm run test:identity-usability

echo "[ci] workbench and schedule planner tests"
npm run test:workbench
npm run test:homework
node --test scripts/schedule-recurrence.test.js scripts/workbench-homework-order.test.js scripts/knowledge-overview.test.js

echo "[ci] shop and settings tests"
npm run test:shop-settings
npm run test:economy-retry
npm run test:economy-mysql
npm run test:wallet-reasons
node --check public/features/max/max-composer.js
node --check public/features/economy/wallet-ledger.js
node --check public/features/max/max-guide-releases.js
node --check public/features/max/max-guide-stations.js
node --test scripts/ranch-page.test.js
node --test scripts/ranch-study.test.js
node --test scripts/ranch-design.test.js
node --test scripts/ranch-gallery.test.js
node --test backend/ranch-world.test.js
node --test scripts/page-shell.test.js scripts/personal-ui.test.js
node --check public/features/max/max-guide-geometry.js
node --check public/features/max/max-guide.js
node --check public/features/settings/settings-profile-link.js
node --check public/features/economy/inventory-sales.js

echo "[ci] Max onboarding, bone sales and wallet UI tests"
npm run test:onboarding

echo "[ci] nickname policy and knowledge learning usability tests"
npm run test:profile-learning
npm run test:learning-workspace
npm run test:learning-assessment
npm run test:learning-analytics
npm run test:learning-research
npm run test:learning-human-contracts
npm run test:learning-companion
npm run test:learning-policy
npm run test:learning-stars
npm run test:learning-structure
npm run test:course-authoring

echo "[ci] activity registration and administration tests"
npm run test:surveys

echo "[ci] admin users page tests"
npm run test:admin-users

echo "[ci] discussion Markdown and LaTeX tests"
npm run test:discussion-markdown

echo "[ci] Max agent and circuit context tests"
npm run test:agent-surfaces
npm run test:aichat-navigation

echo "[ci] registration, notifications, username and course API tests"
node --test scripts/post-merge-fixes.test.js
npm run test:community
node --test backend/max-creation-intent.test.js backend/profile-activity.test.js scripts/community-usability.test.js scripts/max-artifacts.test.js
python3 -B backend/course-upload-client.test.py

echo "[ci] validating required files"
test -f .nvmrc
test -f public/pages/index.html
test -f public/pages/world.html
test -f public/pages/course-map-editor.html
test -f public/pages/markdown-editor.html
test -f public/pages/discussion.html
test -f public/pages/circuit.html
test -f public/pages/circuit-embed.html
test -f public/features/circuit/circuit.css
test -f public/features/circuit/circuit-embed.css
test -f public/features/circuit/circuit-embeds.css
test -f docs/circuit-simulator.md
test -f database/migrations/028_circuit_library.sql
test -f database/migrations/029_circuit_examples.sql
test -f database/migrations/018_create_course_map_settings.sql
test -f database/migrations/024_add_rag_index_revision.sql
test -f backend/server.js
test -f backend/registration-guard.js
test -f public/features/auth/auth-challenge.js
test -f public/features/labs/wien-oscillator-model.js
test -f public/features/auth/registration.css
test -f database/migrations/030_registration_guard.sql
test -f database/migrations/031_auth_circuit_challenges.sql

echo "[ci] checking database scripts for destructive statements"
bash scripts/assert-safe-sql.sh

echo "[ci] done"
