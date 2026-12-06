import { defineConfig } from 'vite';
import { resolve } from 'path';

// Content-Security-Policy voor de login- en beheerpagina: alleen eigen bestanden, en alleen
// praten met de Worker. Mocht er ooit toch vreemde code in de pagina belanden, dan kan die niets
// laden en de sessie nergens heen sturen. Alleen in de build: de dev-server van Vite zet styles
// inline en zou anders geblokkeerd worden.
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  'connect-src https://lychees-mail.artquake.workers.dev',
  "form-action 'none'", // geen formulier dat zonder JavaScript het wachtwoord in de adresbalk zet
  "base-uri 'none'",
  "object-src 'none'",
].join('; ');

const beheerCsp = {
  name: 'beheer-csp',
  apply: 'build',
  transformIndexHtml(html, { filename }) {
    if (!/[\\/](login|admin)\.html$/.test(filename)) return html;
    return html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`);
  },
};

export default defineConfig({
  plugins: [beheerCsp],
  server: {
    port: parseInt(process.env.PORT) || 5173,
    strictPort: false,
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        en: resolve(__dirname, 'en/index.html'),
        artquake: resolve(__dirname, 'werk/artquake.html'),
        reconnectBalance: resolve(__dirname, 'werk/reconnect-balance.html'),
        login: resolve(__dirname, 'login.html'),
        admin: resolve(__dirname, 'admin.html'),
      },
    },
    target: 'es2020',
    minify: 'esbuild',
  },
});
