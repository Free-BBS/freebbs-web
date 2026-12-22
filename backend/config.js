const os = require('os');
const path = require('path');

function readBooleanEnvironmentVariable(name, defaultValue = false) {
  const rawValue = process.env[name];

  if (rawValue === undefined) {
    return defaultValue;
  }

  return ['1', 'true', 'yes', 'on'].includes(rawValue.trim().toLowerCase());
}

module.exports = {
  registrationChallengeRequired: readBooleanEnvironmentVariable('REGISTRATION_CHALLENGE_ENABLED'),
  apiHost: process.env.API_HOST || '127.0.0.1',
  apiPort: Number(process.env.API_PORT || 3001),
  publicWebUrl: process.env.PUBLIC_WEB_URL || 'http://127.0.0.1:3000',
  db: {
    host: process.env.BACKEND_IP || '127.0.0.1',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '',
    database: process.env.MYSQL_DATABASE || 'free_bbs',
    ...(process.env.MYSQL_SOCKET ? { socketPath: process.env.MYSQL_SOCKET } : {}),
  },
  authSecret: process.env.AUTH_SECRET || 'free-bbs-dev-secret',
  agentBaseUrl: process.env.AGENT_URL || 'http://127.0.0.1:5001',
  freebbsAgentInternalToken: process.env.FREEBBS_AGENT_INTERNAL_TOKEN || '',
  agentServiceToken: process.env.AGENT_SERVICE_TOKEN || '',
  agentSettingsRequired: readBooleanEnvironmentVariable('AGENT_SETTINGS_REQUIRED'),
  agentSettingsSocket:
    process.env.AGENT_SETTINGS_SOCKET || path.join(os.tmpdir(), 'free-bbs-agent-config.sock'),
  tsinghuaConnectorRequired: readBooleanEnvironmentVariable('TSINGHUA_CONNECTOR_REQUIRED'),
  settingsEncryptionKey: process.env.SETTINGS_ENCRYPTION_KEY || '',
  llmBaseUrl: process.env.LLM_BASE_URL || 'https://cloud.infini-ai.com/maas/v1',
  llmModel: process.env.LLM_MODEL || 'glm-5.1',
  circuitVisionModel: process.env.CIRCUIT_VISION_MODEL || '',
  courseMaterialsRoot: process.env.COURSE_MATERIALS_ROOT || '',
  courseMaterialsAllowedRoot: process.env.COURSE_MATERIALS_ALLOWED_ROOT || '',
  sandboxBaseUrl: process.env.SANDBOX_URL || 'http://127.0.0.1:8000',
  sandboxOutputDir:
    process.env.SANDBOX_OUTPUT_DIR || path.join(__dirname, '..', '..', 'sandbox', 'outputs'),
  uploadDir: process.env.UPLOAD_DIR || path.join(__dirname, '..', 'database', 'uploads'),
  discussionModerationEnabled: readBooleanEnvironmentVariable('DISCUSSION_MODERATION_ENABLED'),
  discussionModerationEnvironment: process.env.DISCUSSION_MODERATION_ENVIRONMENT || 'test',
  discussionModerationAutoEnabled: readBooleanEnvironmentVariable(
    'DISCUSSION_MODERATION_AUTO_ENABLED',
  ),
  discussionModerationProviderReviewed: readBooleanEnvironmentVariable(
    'DISCUSSION_MODERATION_PROVIDER_REVIEWED',
  ),
  discussionModerationNoticeTestEnabled: readBooleanEnvironmentVariable(
    'DISCUSSION_MODERATION_NOTICE_TEST_ENABLED',
  ),
  discussionModerationAiTestEnabled: readBooleanEnvironmentVariable(
    'DISCUSSION_MODERATION_AI_TEST_ENABLED',
  ),
  discussionModerationAiModel: process.env.DISCUSSION_MODERATION_AI_MODEL || '',
  discussionModerationAutoTestEnabled: readBooleanEnvironmentVariable(
    'DISCUSSION_MODERATION_AUTO_TEST_ENABLED',
  ),
  discussionModerationAutoModel: process.env.DISCUSSION_MODERATION_AUTO_MODEL || 'qwen3.6-27b',
  discussionModerationBackupModel: process.env.DISCUSSION_MODERATION_BACKUP_MODEL || 'glm-5.1',
  discussionModerationAutoImagesEnabled: readBooleanEnvironmentVariable(
    'DISCUSSION_MODERATION_AUTO_IMAGES_ENABLED',
  ),
  discussionModerationImageModel: process.env.DISCUSSION_MODERATION_IMAGE_MODEL || 'kimi-k2.6',
  discussionModerationDir:
    process.env.DISCUSSION_MODERATION_DIR ||
    path.join(
      path.dirname(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'database', 'uploads')),
      'moderation-private',
    ),
  verificationFallback: {
    host: process.env.VERIFICATION_FALLBACK_SMTP || '',
    port: Number(process.env.VERIFICATION_FALLBACK_SMTP_PORT || 465),
    user: process.env.VERIFICATION_FALLBACK_USER || '',
    from: process.env.VERIFICATION_FALLBACK_USER || '',
    pass: process.env.VERIFICATION_FALLBACK_PASS || '',
  },
  mail: {
    host: process.env.BOTMAIL_SMTP || '',
    port: Number(process.env.BOTMAIL_SMTP_PORT || 465),
    user: process.env.BOTMAIL_USER || process.env.BOTMAIL_FROM || '',
    pass: process.env.BOTMAIL_PASS || '',
    from: process.env.BOTMAIL_FROM || process.env.BOTMAIL_USER || '',
  },
};
