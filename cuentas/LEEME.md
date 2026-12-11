# Usuarios de TeleLibre (servidor)

Guarda los perfiles, Mi lista y por dónde va cada película de cada usuario, para seguir viendo en otra TV.
Corre en Netlify (Functions + Blobs), en el sitio `telelibre-cuentas`. La app lo llama desde `src/sync.js` (`SYNC_URL`).

- `cuentas.mjs`: la lógica, probada en `test/cuentas.test.js`. Solo usuario y una clave de 6 números (guardada con scrypt).
- `netlify/functions/api.mjs`: la conecta con Netlify.

## Quién puede crear usuarios

Solo quien tenga el código de invitación de la casa (8 números). Está en Netlify, nunca en este repo: sitio
`telelibre-cuentas` → Project configuration → Environment variables → `TELELIBRE_INVITE`. Entrar en otra TV con un
usuario que ya existe no lo pide.

- Sin esa variable (o si no son 8 números) no se aceptan usuarios nuevos.
- Códigos malos: 10 por conexión al día y 60 entre todas; pasado eso, ese día no se acepta ninguno, ni el bueno.
- Topes: 50 usuarios, 5 altas por conexión al día y 8 claves malas bloquean ese usuario 15 minutos.
- 30 pedidos por minuto por conexión: lo que pase de ahí lo frena Netlify antes de que llegue a la función.

Para cambiar el código, desde una carpeta cualquiera:
`NETLIFY_SITE_ID=<id del sitio> netlify env:set TELELIBRE_INVITE <8 números>` y volver a publicar (abajo). Los usuarios
que ya existen siguen igual.

## Publicar un cambio

Cada publicación a producción gasta 15 créditos de Netlify, del mismo saldo que los demás sitios del equipo: hazlo solo
cuando cambie el servidor y nunca la conectes al CI ni a GitHub.

1. Copia esta carpeta fuera del repo (en la raíz hay otro `netlify.toml`, el de la web).
2. Dentro de la copia: `npm install` y luego
   `netlify deploy --prod --no-build --site <id del sitio> --dir public --functions netlify/functions`.

Sin `--prod` sale una publicación de prueba con su propia dirección, que no gasta créditos (pero usa los mismos usuarios).
