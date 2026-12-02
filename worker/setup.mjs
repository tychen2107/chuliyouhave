import webpush from 'web-push';
const subject = process.argv[2];
if (!/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/.test(subject || '')) {
  console.error('用法：node setup.mjs mailto:你的管理信箱');
  process.exitCode = 1;
} else {
  process.stdout.write(JSON.stringify({subject, ...webpush.generateVAPIDKeys()}));
}
