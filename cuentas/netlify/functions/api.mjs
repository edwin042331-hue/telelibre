// Publica cuentas.mjs en Netlify (Functions + Blobs).
import { getStore } from '@netlify/blobs';
import { createHandler } from '../../cuentas.mjs';

// Consistencia fuerte: si una TV acaba de guardar, la que enciende un segundo después tiene que verlo.
export function blobStore(blobs) {
  return {
    async get(key) {
      const r = await blobs.getWithMetadata(key, { type: 'json' });
      return r ? { value: r.data, tag: r.etag } : null;
    },
    async put(key, value, tag) {
      const r = await blobs.setJSON(key, value, tag === null ? { onlyIfNew: true } : tag ? { onlyIfMatch: tag } : {});
      return r.modified;
    },
    del: key => blobs.delete(key),
    async count(prefix) {
      return (await blobs.list({ prefix })).blobs.length;
    }
  };
}

// El código de invitación está en las variables del sitio en Netlify (TELELIBRE_INVITE), nunca en el repo.
export default (request, context) =>
  createHandler(blobStore(getStore({ name: 'cuentas', consistency: 'strong' })), { invite: process.env.TELELIBRE_INVITE })(request, context.ip);

export const config = {
  path: '/api',
  // 30 pedidos por minuto por conexión: una TV hace uno cada 3 minutos mientras se ve algo. Lo demás ni llega a la función.
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ['ip', 'domain'] }
};
