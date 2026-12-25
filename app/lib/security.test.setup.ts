// 必須最先載入：部分 route 在載入時就會建立 OpenAI client。全部是假值，不會連到正式環境。
export const SECRET = 'local-security-test-secret';
process.env.WP_SERVICE_TOKEN = SECRET;
process.env.ADMIN_USER_IDS = '1';
process.env.OPENAI_API_KEY = 'test';
process.env.NEXT_PUBLIC_ACCESS_KEY_ID = 'test';
process.env.NEXT_PUBLIC_SECRET_ACCESS_KEY = 'test';
delete process.env.YOUTUBE_WORKER_URL;
