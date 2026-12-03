import { createHandler } from './automation.js';
export const config={api:{bodyParser:false}};
export default createHandler(null,'stripe-webhook');
