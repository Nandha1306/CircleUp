const names = ["identity","groups","rules","realtime","location","media","notifications"];
const serviceName = process.argv[2];
if (!names.includes(serviceName)) {
  throw new Error('Choose one service: ' + names.join(', '));
}
process.env.CIRCLEUP_LOCAL = '1';
void import('../services/' + serviceName + '/src/server.ts');
