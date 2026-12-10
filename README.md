# El Especulador del WoW · Cloudflare y GitHub Pages

Aplicación para WoW Forever, Europa, PvP y Alianza, con acceso por contraseña. Versión cloud 0.3.0. Es una sola web: el [panel de la hermandad](#panel-de-la-hermandad), con los precios que comparte toda la hermandad, y para el propietario su cartera como una pestaña más («Mi cartera»).

La interfaz, contabilidad, inventario, cálculos y datos persistentes se ejecutan en Cloudflare Workers con SQLite en un Durable Object. Puedes importar los archivos de Auctioneer desde el navegador o emparejar el sincronizador del PC para enviar sus cambios por HTTPS.

El código está en el repositorio público [carulla94/el-especulador-del-wow](https://github.com/carulla94/el-especulador-del-wow): cualquiera puede leerlo, pero solo quien está invitado en **Settings > Collaborators** puede subir ramas. Que el código sea público no abre la app: la cuenta en la nube, en [oro-hermandad.pages.dev](https://oro-hermandad.pages.dev/), sigue pidiendo la contraseña del propietario, y el panel de la hermandad, una clave personal o el código de 4 cifras. No subas nunca contraseñas, claves ni SavedVariables personales. Lee [CONTRIBUTING.md](CONTRIBUTING.md) para el entorno de desarrollo y el flujo de ramas.

## Edición local para GitHub Pages

GitHub Pages sirve archivos estáticos. Esta edición reutiliza los cálculos y los importadores de la app, y guarda la cartera en **IndexedDB de este navegador**. Permite importar manualmente Lua/JSON/AHL1, registrar movimientos, configurar reglas y exportar o restaurar copias JSON. No conecta la cuenta de Cloudflare ni envía los archivos importados a un servidor. Tampoco muestra el panel de la hermandad: Pages es público y nunca contiene datos de la hermandad.

Los datos son distintos en cada navegador, perfil, dispositivo y origen. Borrar los datos del sitio, usar navegación privada o perder el perfil puede hacer perder la cartera local. Exporta copias JSON con frecuencia; el sitio no ofrece una contraseña que proteja los datos de otra persona que use ese mismo perfil. La sincronización automática desde el PC y las claves de equipos pertenecen a la edición en Cloudflare. La interfaz de Pages identifica este modo y conserva un enlace a la app en la nube.

```text
npm run build:pages
python -m http.server 8000 --bind 127.0.0.1 --directory dist-pages
```

Abre `http://127.0.0.1:8000/` para revisar el resultado. El directorio `dist-pages` se genera desde una lista limitada de archivos: interfaz, módulos de cálculo e importación, runtime local y ZIP del addon. No incluye el Worker, contraseñas, tokens, cartera ni el sincronizador del PC. No abras el HTML mediante `file://`: los módulos e IndexedDB necesitan un origen HTTP/HTTPS estable.

Para publicar:

1. El repositorio es público, así que GitHub Free permite Pages. **Una página de Pages es pública para todo internet**: no publiques en ella carteras, escaneos personales ni datos de la hermandad.
2. En **Settings > Pages > Build and deployment > Source**, selecciona **GitHub Actions**. Este paso debe habilitarse en GitHub; añadir el archivo del flujo no activa Pages por sí solo.
3. Abre **Actions > Publicar edición local en GitHub Pages > Run workflow**, selecciona `main` y ejecuta. El flujo prueba el proyecto, construye `dist-pages` y publica solo ese artefacto con las acciones oficiales de GitHub y su token temporal OIDC. No utiliza la clave de Cloudflare ni necesita secretos propios.
4. Utiliza la URL que confirme el despliegue. Si se publica como sitio de proyecto, la ruta esperada es `https://carulla94.github.io/el-especulador-del-wow/`; la URL solo está disponible cuando Pages está habilitado y el flujo termina correctamente.

La publicación de Pages es manual por diseño. Para publicar cambios, vuelve a ejecutar su flujo después de fusionar la rama revisada en `main`. El flujo de Cloudflare existente sigue publicando la edición en la nube al cambiar `main`.

El flujo independiente **Comprobar Pages con Chromium** prueba el artefacto bajo una ruta de proyecto real. Comprueba la persistencia de ajustes y compras tras recargar usando IndexedDB de Chromium, la descarga de la copia JSON y el fallo claro cuando IndexedDB está bloqueado. También verifica que ese modo no envía peticiones a una API ni a otros servidores. No recibe credenciales de Cloudflare ni publica cambios. Para ejecutarlo en un entorno de desarrollo preparado:

```text
npm install
npm run build:pages
npx playwright install chromium
npm run test:browser
```

Referencias oficiales: [qué es GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages), [crear un sitio y planes compatibles](https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site) y [flujos personalizados para Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).

## Publicar en tu cuenta

Necesitas Node.js 22.13 o superior para las herramientas de desarrollo. El navegador del usuario no necesita instalar nada. El sincronizador opcional del PC requiere Python 3.10 o superior; no ejecuta el servidor ni hace cálculos de trading.

```text
npm install
npm test
npx wrangler whoami
npx wrangler login
npm run check:deploy
npm run deploy
npx wrangler secret put OWNER_PASSWORD
```

Omite `login` si Wrangler ya tiene sesión. Usa una contraseña exclusiva de al menos 16 caracteres. El secreto se introduce por la entrada interactiva de Wrangler o en Variables y secretos del Worker: **nunca lo escribas en este repositorio**. Hasta configurarlo, la cuenta responde cerrada con 503; solo es visible la página de acceso. No utilices despliegues temporales en una cuenta distinta.

Cloudflare construye los ZIP del sincronizador y del puente mediante `scripts/prepare-downloads.mjs` antes de desplegar. El mismo paso copia `src/especular.mjs` a `public/especular.js` (archivo generado, fuera de Git) para que el panel de la hermandad use en el navegador exactamente las reglas del servidor. El resto del código de aplicación no necesita paquetes de ejecución externos. Wrangler es una dependencia de desarrollo.

`wrangler.jsonc` conserva el nombre estable del Worker y de su clase `Portfolio`. No cambies esos nombres ni elimines su namespace si quieres mantener los datos. La configuración crea la base SQLite de la cartera con la migración `v1` y la del mercado de la hermandad (`GuildMarket`, binding `GUILD`) con la migración aditiva `v2`, que no toca `Portfolio`.

También puedes conectar este repositorio desde Workers & Pages → Create application → GitHub. Directorio raíz del proyecto; comando de construcción `npm run build`; despliegue `npx wrangler deploy`. Conserva la configuración del repositorio y añade `OWNER_PASSWORD` como secreto del Worker.

## Alternativa: desplegar desde GitHub Actions

El flujo `.github/workflows/deploy-cloudflare.yml` valida y publica esta misma app en tu cuenta de Cloudflare. Usa las acciones oficiales de GitHub para preparar Node.js 24.16.0 y Python 3.13; instala las herramientas del proyecto, ejecuta las pruebas de Node y del sincronizador, construye las descargas y comprueba el paquete de Wrangler antes de publicar.

1. En el repositorio, abre **Settings > Secrets and variables > Actions > New repository secret**. Los secretos no son visibles aunque el código sea público.
2. Nombre del secreto: `CLOUDFLARE_API_TOKEN`. Guarda ahi la clave de usuario limitada a **Workers Scripts: Edit** para la cuenta de Cloudflare indicada en el flujo. Este paso concede al flujo de GitHub acceso de despliegue a esa cuenta y debe estar autorizado por su titular. Nunca pegues la clave en el codigo, en un issue ni en los logs.
3. Abre **Actions > Validar y publicar en Cloudflare > Run workflow**, selecciona `main` y ejecuta el flujo. Los siguientes cambios en `main` volveran a validar y publicar automaticamente.
4. Comprueba la URL confirmada por Wrangler y configura `OWNER_PASSWORD` como secreto del **Worker en Cloudflare**, con al menos 16 caracteres. No es una variable de construccion ni un secreto que este flujo necesite en GitHub.

Si falta `CLOUDFLARE_API_TOKEN`, las pruebas y la construccion se ejecutan, el despliegue se omite sin error y el resumen indica como habilitarlo. El flujo no recibe eventos de pull requests, solo permite publicar `main`, concede a `GITHUB_TOKEN` permiso de lectura del codigo y serializa los despliegues sin interrumpir una migracion en curso. La clave de Cloudflare solo se entrega a la comprobacion de disponibilidad y al paso de publicacion, despues de las validaciones.

La cuenta de destino esta fijada en `CLOUDFLARE_ACCOUNT_ID`; no se selecciona automaticamente una cuenta distinta. La clave debe permitir las operaciones necesarias en esa cuenta. Si Cloudflare rechaza la creacion inicial por permisos, crea primero el Worker `el-especulador-del-wow` desde el panel con tu sesion habitual y vuelve a ejecutar el flujo. No amplíes permisos ni habilites servicios ajenos a esta app sin revisar el motivo del error.

Referencia oficial: [Cloudflare con GitHub Actions](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/).

## Entrar y traer tus datos

1. Abre la URL que confirme Cloudflare y entra con la contraseña del Worker.
2. En Ajustes puedes restaurar la copia JSON de la versión local. Se recalculan los costes FIFO y los beneficios; no se confía en los resultados declarados por el archivo. Antes de sustituir datos se conserva una copia interna, descargable en `/api/backups/previous` tras iniciar sesión.
3. En Auctioneer puedes importar el histórico `Auctioneer_Stats_OverTime.lua` y las observaciones `EspeculadorBridge.lua`. Selecciona el reino y confirma el mercado. Se conserva cada variante y fecha original.
4. Para envío automático, crea una clave para tu PC. Se muestra una sola vez. Descarga el sincronizador desde esa misma sección, ejecuta `SINCRONIZAR.cmd` e introduce URL, clave, carpeta y reino. La clave no se guarda en el código ni en archivos del programa: permanece en memoria hasta cerrarlo.
5. WoW debe guardar los archivos mediante `/reload` o salida del juego. La nube no puede leer carpetas de tu PC ni forzar escaneos. El sincronizador solo lee y envía los dos archivos compatibles; no compra ni publica.

Las claves del PC solo permiten enviar datos de mercado, no leer movimientos, exportar copias o registrar operaciones. Puedes revocarlas desde la app sin borrar los escaneos ya recibidos.

## Panel de la hermandad

Todo el mundo entra por el mismo sitio: `/` lleva a `/hermandad`, y el mismo campo admite la clave `gld_…` de un miembro o la contraseña del propietario. Pestañas: **Hoy** (lo primero que hay que mirar), **Mercado**, **Qué compensa** (con qué farmear en una columna por profesión), **Cuándo vender** (qué día y a qué hora se paga más y se vende más, para todo el mercado, una categoría o un objeto), **Pesca**, **Balance** (aparece cuando ya hay dos semanas de precios), **Mi cartera** (solo el propietario) y **Hermandad** (miembros, unirse y descargas).

**Mi cartera** es `public/cartera.js`, que el Worker solo sirve con la sesión del propietario. Sigue usando su propio Durable Object (`Portfolio`) y su API (`/api/state`, `/api/transactions`, `/api/settings`): lee los precios del panel para valorar el inventario, pero nada de la cartera se envía a la hermandad. La página antigua sigue en `/index.html` para Auctioneer y para restaurar copias.

Para verlo en local con datos de ejemplo: `node scripts/prepare-downloads.mjs` y `node scripts/dev-local.mjs --demo` (treinta días de precios, con chollos) o `--demo=lanzamiento` (solo hoy, como el primer día). Entra con la contraseña de pruebas que aparece en `scripts/dev-local.mjs` y en la consola se imprime una clave de miembro.

`/hermandad` es una página aparte, fuera del juego, con el mercado que ve **toda la hermandad** con el addon Oro de Hermandad (cada addon 0.4 o posterior comparte sus escaneos en el juego, y desde la 0.5.1 también el pescado, y basta con que 1 o 2 personas tengan el subidor del PC para que lleguen al panel, ver [Retransmisión](#retransmisión-con-1-o-2-subidores-basta)): chollos del día con la compra y reventa calculadas (comisión del 5 % y depósitos incluidos), una tabla de materiales y consumibles por categoría que se puede ordenar, filtrar y exportar a CSV para Excel, la vista «Qué compensa» (qué farmear, qué comprar para revender, qué fundir y un mapa de cada objeto según lo barato que está y cuánto varía su precio), la vista «Pesca» (las mejores zonas para pescar sin bancos y los mejores bancos según lo que pica en cada sitio, si cada pez compensa venderlo crudo, al mercader, cocinarlo o destilarlo en aceite y elixir, y «Cuándo vender»: un mapa de calor por día de la semana y franja de 4 horas, hora de España, hecho con los escaneos de los últimos 28 días, con el interruptor «Precio / Ventas»: desde el addon 0.6.0, que escanea la subasta él mismo, también las ventas estimadas de cada franja y la hora a la que conviene poner o igualar el precio; necesita el addon 0.5.0 o posterior, que apunta el pescado; con el addon Forever Fishing y el subidor del PC 0.5.0 añade también tus sesiones de pesca valoradas a precios del día, tu ritmo real de capturas y lo que de verdad pica en cada zona), el balance semanal, el detalle de cada objeto con 60 días de precios, el patrón por día de la semana cuando hay datos suficientes y una calculadora editable. Las reglas son las de `src/especular.mjs`, gemelo exacto del `Spec.lua` del addon; el contrato compartido está en `test-vectors/especular-v1.json`. Durante el lanzamiento el panel lo dice claramente: «Aprendiendo precios» los primeros 7 días y sin chollos hasta el 18 de noviembre.

Es independiente de la cartera: usa su propio Durable Object (`GuildMarket`), su propia base SQLite, sus propias claves, su propia cookie y su propio CSRF. Las rutas son `/api/guild/*`; sin el binding `GUILD` responden 503 «Hermandad no configurada».

**Un mercado por facción.** El juego ya no le dice al addon el reino, así que la misma subasta llega al panel con varios nombres (`CAMWOWEU4Realm4PvP`, `CAMWOWEU4Realm6PvP`, `Forever`…): el panel muestra un solo mercado por facción, con el nombre más pequeño de la forma `CAMWOW…Realm…` que tenga datos (el mismo en el que se ponen de acuerdo los addons 0.6.1; se elige una vez y no cambia), guarda ahí lo que llegue con cualquier otro nombre de esa facción (la respuesta al subidor sigue con el nombre con el que envió, y `storedIn` dice dónde se guardó) y junta solo lo que ya estaba con los otros nombres, objeto a objeto, por tandas de hasta 5.000 filas que entre todas no pasan de la mitad de la cuota diaria de escritura, así que a los envíos les queda la otra mitad. Para que siempre termine, el primer objeto de cada tanda puede pasarse del límite en dos casos: uno de más de 5.000 filas pasa si cabe en lo que queda de esa mitad, y uno que por sí solo no quepa en la mitad entera pasa cueste lo que cueste, pero solo en la primera petición del día (UTC), antes de que se escriba nada más; ese día los envíos tienen solo lo que ese objeto deje de la cuota, y puede no dejar nada (con la cuota por defecto eso pide un objeto con unas 5.000 filas de historial; con `GUILD_WRITE_ROWS_PER_DAY` en su mínimo, 1.000, basta con unas 100). Con un historial grande eso tarda semanas, pero mientras tanto el mercado ya enseña también lo que sigue con los nombres antiguos. Alianza y Horda nunca se mezclan, y los enlaces con un nombre antiguo siguen abriendo el mercado.

**Cómo lo configura el propietario**

1. Despliega la rama revisada: `wrangler.jsonc` ya declara el binding `GUILD` y la migración `v2`. No hace falta ningún secreto nuevo.
2. Entra en la app con tu contraseña y pulsa **Hermandad** en el menú. Como propietario puedes hacerlo todo.
3. En **Miembros**, añade a cada compañero con el nombre que quieras mostrar (no hace falta que sea su personaje). Se crea su clave personal `gld_…`: **se muestra una sola vez**, cópiala y envíasela por privado. Se guarda solo su SHA-256.
4. Si quieres ayuda, haz administrador a alguien: podrá crear y revocar claves de miembros normales. Revocar a un miembro corta sus claves al momento (el panel lo saca en el siguiente minuto); marca «borrar también sus precios» si subió datos falsos.
5. Para que la hermandad vea el panel sin clave, pon el **código de 4 cifras** (ver abajo) y pásales la dirección `https://oro-hermandad.pages.dev/hermandad` y el código.

**Dirección del panel**

El panel está en **https://oro-hermandad.pages.dev** desde noviembre de 2026. Es un proyecto de Cloudflare Pages (`entrada/`) que pasa cada petición, tal cual, al Worker `el-especulador-del-wow`: los datos, las claves y el código son los mismos. Lo publica `deploy-cloudflare.yml` justo después del Worker; la clave `CLOUDFLARE_API_TOKEN` necesita para eso el permiso **Cloudflare Pages: Edit**, además de los del Worker.

La dirección antigua, `el-especulador-del-wow.arqcon-cat.workers.dev`, sigue funcionando: los subidores configurados con ella siguen enviando. Para pasar un subidor a la nueva, abre `HERMANDAD.cmd --reset` y vuelve a poner la dirección nueva, la carpeta de WoW y tu clave. No la quites mientras quede algún subidor con la antigua. Las cookies son de cada dirección: en la nueva hay que volver a entrar (con clave, contraseña o código).

**Código de 4 cifras para ver el panel**

Quien abra `…/hermandad` sin entrar ve la pantalla de entrada con el campo **Código de la hermandad**. Con el código correcto ve el panel en solo lectura, igual que con el enlace para ver (ver abajo): sin nombres, sin lo personal y sin poder cambiar nada. Arriba sale «Solo lectura» y el botón **Entrar**, para quien tenga clave o contraseña. Su aparato lo recuerda **30 días** (cookie `__Host-especulador_codigo`, firmada, que no lleva el código).

- **El código es un secreto del Worker, `GUILD_VIEW_PIN`**, de exactamente 4 cifras. Se pone en Cloudflare: Workers y Pages → `el-especulador-del-wow` → Configuración → Variables y secretos → Añadir → tipo **Secreto**, nombre `GUILD_VIEW_PIN`. No va nunca en el repositorio. Sin él (o si no son 4 cifras), el panel solo se ve con clave, contraseña o enlace para ver.
- **Para cambiarlo**, edita el secreto: quien entró con el código viejo tiene que escribir el nuevo. Para quitarlo, borra el secreto.
- **Intentos:** solo cuentan los códigos equivocados. 5 desde una misma conexión la cierran 15 minutos; 10 en una hora o 40 en un día, vengan de donde vengan, cierran el código para todos hasta que pase esa hora o ese día (las claves y la contraseña siguen funcionando). Con 10.000 códigos posibles, adivinarlo así llevaría meses; aun así, cámbialo si se filtra.
- Se comprueba con `POST /api/guild/pin` y `{"code": "1234"}`; abre lo mismo que el enlace para ver.

**Enlace para ver**

Al final de **Hermandad → Miembros**, quien administra (el propietario o un administrador) puede pulsar **Crear enlace**. Sale una dirección `…/hermandad?ver=<código>`: quien la abra ve el panel **en solo lectura y sin entrar**, con las pestañas Hoy, Mercado, Qué compensa, Cuándo vender, Pesca y Balance, el detalle de cada objeto y las exportaciones CSV.

- **No ve nombres.** El nombre de quien vio cada precio sale como «un compañero», y tampoco aparece quién hizo el último envío.
- **No ve lo personal:** las sesiones de pesca de cada uno (solo lo que pica en cada zona, sumado), la cartera, los miembros, las claves ni la descarga del subidor.
- **No puede cambiar nada:** cualquier cambio sigue pidiendo una sesión con clave o contraseña. Si ya has entrado, tu sesión manda sobre el enlace.

Gestión del enlace:
- **Cambiar enlace** crea uno nuevo, y el anterior deja de funcionar al momento.
- **Quitar enlace** lo apaga.
- Un enlace cambiado o quitado no vuelve a valer nunca, aunque se cree otro.
- La página no se indexa en buscadores (`noindex` y `X-Robots-Tag`), pero el enlace funciona para cualquiera que lo tenga: pásalo solo a quien quieras.

El código es una firma HMAC de `SESSION_SECRET` y `OWNER_PASSWORD`, así que el panel no guarda ningún secreto nuevo. Por eso, **si cambias la contraseña del propietario o el secreto de sesiones, el enlace también cambia**: vuelve a copiarlo en Hermandad y pásalo de nuevo. Las peticiones lo llevan en la cabecera `X-Guild-View` y solo abren `GET /api/guild/me`, `market`, `item`, `timing`, `export.csv` y `fishing`; se gestiona con `POST /api/guild/view-link` y `{"action": "on" | "rotate" | "off"}`.

**Si no recuerdas la contraseña del propietario**, no se puede leer en ningún sitio. Pon una nueva de una de estas dos formas:
- en Cloudflare: Workers & Pages → `el-especulador-del-wow` → Settings → Variables and Secrets → `OWNER_PASSWORD`;
- con `npx wrangler secret put OWNER_PASSWORD`.

Cambiarla cierra las sesiones abiertas y cambia el enlace para ver.

Límites de la app (no son los del plan de Cloudflare): 50 miembros y 50 claves activas, 300 objetos por mercado, 60 compañeros retransmitidos por mercado (activos en 30 días) y 2.000 códigos de personaje en total, 180 días de historia, envíos de hasta 2 MiB y 24 envíos por miembro y día. Quien se une tarde guarda como mucho los 30 días anteriores a su primer envío. Un objeto que se queda sin días (por la retención o porque se borraron los precios de un miembro) desaparece del mercado y libera su hueco.

**Cuota diaria de escritura.** El plan gratuito de Cloudflare limita las filas que los Durable Objects escriben al día por cuenta (100.000 cuando se diseñó esto; se reinicia a las 00:00 UTC), y la cartera comparte esa cuota. Por eso la hermandad se reserva como mucho 40.000 filas al día, índices incluidos: al llegar, el panel responde 429 «La hermandad ha agotado por hoy su cuota de escritura…» sin guardar nada, y el subidor lo vuelve a intentar solo. Quien administra ve las filas del día en `GET /api/guild/me` (`writesToday`). Medido con el código de esta rama sobre SQLite real, con 120 objetos por miembro:

| Caso | Filas escritas |
| --- | --- |
| Un envío normal (lo nuevo desde el anterior) | unas 700 |
| 10 miembros con 3 envíos al día | unas 22.000 al día |
| 10 miembros con 8 envíos al día | unas 53.000 al día (llega al límite por la tarde) |
| Primer envío de quien se une con 120 días de historia | unas 19.000 |
| Reenvío completo sin nada nuevo (subidor antiguo o `--reset`) | unas 700 |

Desde el addon 0.6.0 cada miembro escanea la subasta con el propio addon, así que las cuentas van por escaneos guardados. Cada escaneo guardado de una persona son unas 700 filas (161 puntos, los días y los agregados, medido con este código). El addon guarda como mucho 8 escaneos por persona y mercado al día; los demás solo refrescan los precios en el juego (en el modo `auto` se escanea en cada visita a la subasta) y no escriben nada en el panel:

| Caso (0.6.0) | Escaneos guardados al día | Filas al día |
| --- | --- | --- |
| Peor caso: 10 personas que escanean, 8 cada una | 80 | unas 56.000 (más que las 40.000 por defecto) |
| Caso realista: 5 personas, 4 cada una | 20 | unas 14.000 |

Las ventas estimadas no añaden filas: van en el mismo punto del escaneo (un punto reenviado cuya venta cambia es una actualización, contada como cualquier punto cambiado). Si se llega al límite, `CUOTA` y `ENVIO` siguen repartiendo como abajo, y una hermandad que escanea mucho pasa a Workers Paid y sube `GUILD_WRITE_ROWS_PER_DAY`. El límite de 24 envíos por clave y día no cambia; el subidor 0.6.0 escribe en su aviso para el addon cuántos envíos le quedan hoy (`quedan`), y con 2 o menos el addon deshabilita «Guardar y subir» (los precios se suben al salir del juego).

Los compañeros retransmitidos (ver abajo) pueden usar como mucho el 75 % de esa cuota (30.000 filas con el valor por defecto) y 12.000 filas por envío. Entran por turnos, primero los que llevan más tiempo sin guardarse (los nuevos y los que esperaban), y uno que no cabe no frena a los demás: el envío se acepta igual y el panel devuelve los que faltan. Si no caben en ese envío (`ENVIO`: 12.000 filas son unos 6 a 9 compañeros con un día de escaneos), el subidor los manda enseguida en otro; si se acabó su parte de la cuota del día (`CUOTA`), los manda pasada la medianoche UTC (las 01:00 o las 02:00 en España). Un compañero con mucho atrasado entra solo en un envío aunque pase de las 12.000 filas. Medido con este código: un compañero que escanea 3 veces al día los 100 objetos de la lista cuesta unas 1.300 filas al día, y que un segundo subidor envíe esos mismos escaneos no cuesta casi nada (unas 20 filas al día, sus recibos). Con la cuota por defecto caben unos 20 compañeros que escaneen así, además de los propios subidores; el diseño calcula con margen (unas 1.840 filas por compañero, unos 15). Las lecturas se quedan muy por debajo (unas 76.000 filas al día en el caso de 3 envíos). Si la hermandad sube más que eso, pasa a Workers Paid y aumenta el límite con la variable `GUILD_WRITE_ROWS_PER_DAY` (por ejemplo en `vars` de `wrangler.jsonc`). Antes de fusionar, comprueba los límites vigentes en la [documentación de Cloudflare](https://developers.cloudflare.com/durable-objects/platform/limits/).

**Cómo se une un miembro**

1. Instala el addon Oro de Hermandad. Primero, con la app de CurseForge (en cuanto esté publicado allí): World of Warcraft → instalación de WoW Forever → «Oro de Hermandad» → Instalar; la app lo mantiene al día. Si no usas la app, descarga `OroHermandad.zip` de [las versiones publicadas](https://github.com/carulla94/el-especulador-del-wow/releases) y descomprímelo en `_forever_/Interface/AddOns`. Auctionator es opcional. Para aportar precios no hace falta nada más: el addon escanea la subasta (botón «Escanear», o solo al abrirla) y comparte cada escaneo de la subasta del addon con la hermandad.
2. Entra en `https://<tu-worker>/hermandad` con su clave. En **Unirse y descargas** tiene el subidor.
3. Solo 1 o 2 personas de la hermandad (las que suelen jugar más o dejan el PC encendido) usan el **subidor para Windows**, la ventana «Oro de Hermandad · Subidor» (`Subidor_Windows.zip`, en cada versión de GitHub junto al addon; no hace falta instalar Python):
   1. Clic derecho en el zip → Propiedades → marca «Desbloquear» → Aceptar (si no, Windows puede bloquear el lanzador porque viene de internet).
   2. Extrae la carpeta.
   3. Abre «Abrir subidor.cmd» y pega la clave; la primera vez pide también la dirección del panel y la carpeta de WoW, y ofrece un acceso directo en el escritorio.

   Sube sola mientras está abierta, cada vez que WoW guarda (`/reload`, salir del juego o el botón «Guardar y subir» del addon). La clave se guarda cifrada con DPAPI. Para actualizar: cierra el subidor, desbloquea el zip nuevo y extrae la carpeta encima de la anterior; la clave se conserva. Quien tiene el subidor actualiza **primero** el addon y el subidor a la 0.6.0 (si no, el panel no recibe las ventas); después, el resto actualiza el addon. La primera vez sal del juego del todo y vuelve a entrar, para que el addon vea el aviso del subidor. Quien ya tiene Python puede usar la versión de consola (`Sincronizador_PC.zip`, `HERMANDAD.cmd`, Python 3.10 o superior), que funciona igual que antes. Las guías están en `pc_sync/LEEME_WINDOWS.txt` y `pc_sync/LEEME.md`.

**Versiones del addon y del subidor**

Cada versión de GitHub (`oro-hermandad-vX.Y.Z`) lleva `OroHermandad.zip` y `Subidor_Windows.zip`, así que los enlaces `releases/latest/download/…` del panel y de las guías siempre funcionan. La crea el flujo «Publicar Oro de Hermandad», que solo lanza una persona: comprueba que la versión es la misma en la etiqueta, el TOC, `Core.lua`, `History.lua` y `CAMBIOS.md`, pasa las pruebas, empaqueta el addon como CurseForge y lo compara con `scripts/build-oro-hermandad.mjs`, construye el subidor en Windows y, si esa compilación falla, publica igual con el subidor anterior sin cambios. Después sube el addon (solo el addon) a CurseForge. El panel y el subidor son la herramienta de esta hermandad: no van en CurseForge. Los pasos que hacen las personas (cuenta y proyecto de CurseForge, clave, licencia, orden de publicación) están en [CONTRIBUTING.md](CONTRIBUTING.md#publicar-una-versión-de-oro-de-hermandad).

**Retransmisión: con 1 o 2 subidores basta**

La mayoría de la hermandad solo instala el addon. Cada addon que termina un escaneo de la subasta del addon (o, en las versiones 0.4 y 0.5, uno de Auctionator) envía un resumen de los precios de la lista fija a la hermandad por el canal oculto de los addons (desde la 0.6.0 con las unidades vendidas estimadas de cada objeto), y el addon de quien tiene el subidor lo guarda en `OroHermandadHist` (como mucho 15 días de cada compañero) para que el subidor lo envíe al panel como un observador más. Si el PC del subidor estaba apagado, al entrar en el juego su addon pide a los compañeros conectados lo que escanearon en las últimas 72 horas. Todos los addons usan además esos escaneos dentro del juego (más observadores en Especular, «Un compañero lo vio hace 10 min.»).

- **Invisible**: ni líneas en el chat, ni sonidos, ni ventanas, ni clics de más. El addon lee la subasta, pero nunca compra, pone ni cancela nada, y no cambia nada de Auctionator (solo lee sus precios si lo tienes). Cada personaje guarda y comparte como mucho 8 escaneos al día, uno cada 30 minutos como mínimo, por la misma cola y al mismo ritmo que los mensajes de profesiones (que siempre pasan antes), y nada sale en combate, en mazmorras o con los mensajes de addons restringidos: espera. Los addons 0.2 y 0.3 ignoran estos mensajes y siguen funcionando.
- **Quién pide lo perdido**: solo el PC con el subidor, que crea la carpeta de aviso `Interface/AddOns/OroHermandad_Subidor` (dos archivos fijos, sin datos). Una carpeta nueva solo se ve tras salir del juego del todo; hasta entonces sirve `/oro subidor on`. `/oro subidor off|auto` lo cambia y `/oro compartir off` deja de compartir tus escaneos (sigues viendo los de la hermandad).
- **En el panel** se cuentan personas, no subidores: la tira de arriba dice «4 personas aportan (2 suben)». El mismo personaje enviado por dos subidores es un solo observador (mismo código, mismas filas: la segunda copia no escribe nada), y los personajes de la cuenta de un subidor (sus alts) cuentan como esa persona. Los alts de quien no sube cuentan como personas distintas: el juego no permite saber que son de la misma cuenta. Con 3 personas o más un precio que se aleja demasiado del resto se descarta, y «Fiable» necesita al menos 2 personas.
- **Límites**: 60 compañeros por mercado y 2.000 códigos en total (si no caben, el panel los devuelve como `LIMITE_DE_OBSERVADORES`), y la cuota de escritura de arriba. Un compañero cuenta desde 14 días atrás (la ventana del precio normal).
- **Borrar los precios de un miembro** (revocar con la casilla marcada) borra lo que él escaneó, también lo que otros retransmitieron de sus personajes (aunque el panel los viera primero como compañeros retransmitidos: el resultado no depende del orden de los envíos), y todo lo que él retransmitió de otros. Sus códigos se olvidan. Limitación: una fila de un compañero que él fue el último en cambiar se borra aunque otro subidor también la hubiera enviado; el otro subidor la vuelve a enviar solo dentro de su ventana de reenvío (2 días).

**Qué se comparte**

Al terminar un escaneo completo de la subasta, Oro de Hermandad comparte con tu hermandad, por el canal oculto de los addons (no se ve en el chat), el precio más bajo y las unidades de los objetos de la lista fija, la hora del escaneo y el reino y la facción, y desde la 0.6.0 cuántas unidades de cada uno se han vendido según la estimación entre dos escaneos tuyos. Los nombres de vendedores, compradores y pujadores no se guardan ni se comparten, y tus propias ventas se quedan en tu PC. Nada más: ni tu oro, ni tus bolsas, ni tus subastas, ni tus objetos extra. Los PC con el subidor envían esos precios al panel identificados solo con un código de 8 cifras por personaje (un hash del nombre del personaje y de la hermandad): los nombres de los personajes nunca salen del juego. Ese código es seudónimo, no anónimo: quien conozca la lista de la hermandad podría calcularlo. Si no quieres compartir tus escaneos, escribe `/oro compartir off`.

El subidor envía solo `OroHermandadHist`: precios, cantidades y escaneos de los objetos vigilados (los suyos y los que compartieron los compañeros), su nombre, precio de vendedor y categoría, los depósitos aprendidos, el mercado (reino y facción) y esos códigos. Nunca envía `OroHermandadDB` ni `OroHermandadCharDB` (nombres de personajes, lista de la hermandad, profesiones) ni la base de datos de Auctionator. El panel muestra el nombre que puso quien administra para quien sube precios, y «un compañero» para quien solo comparte desde el juego; nunca el nombre de un personaje ni su código (quien administra solo ve cuántos personajes tiene vinculados cada miembro). Los precios publicados no son ventas confirmadas: todo cálculo es una estimación que hay que comprobar en la subasta.

**Base de datos de la hermandad (0.4).** El cambio es aditivo y lo hace el propio Durable Object al arrancar, una sola vez y en una transacción (`guild_meta.schema` pasa de 1 a 2): dos tablas nuevas (`guild_observers`, los códigos y su hueco; `guild_observer_markets`, dónde y cuándo se vio a cada compañero) y una columna `uploaded_by` en las observaciones. No se cambia ni se borra ninguna fila; las filas de antes siguen en el hueco de su miembro y la primera subida 0.4 de ese miembro les asocia sus códigos sin moverlas. No hace falta migración de wrangler (siguen `v1` y `v2`). Las pruebas abren con este código una base escrita por la versión anterior (`test/fixtures/relay/guild-v1.mjs`) y comprueban que no cambia nada. El panel sigue aceptando el formato de envío 1 de los subidores 0.3.

**Ventas estimadas (0.6.0).** Una serie del envío puede llevar `sold: [[t, dt, unidades]]`: la venta estimada de un punto de esa serie (las unidades que desaparecieron entre dos escaneos completos de la misma persona, `dt` segundos antes de `t`). El cambio de la base también es aditivo: al arrancar, el Durable Object mira `PRAGMA table_info(guild_obs_point)` y añade solo las columnas que faltan, `dt` y `sold`, que admiten NULL. Las filas de antes quedan con NULL (sin venta), y los subidores 0.5.x, que no mandan `sold`, siguen funcionando igual. Un punto reenviado conserva la venta más larga (a igual `dt`, la de más unidades) y un punto sin venta nunca borra una. «Cuándo vender» pasa a `cuando-vender-2` (la caché se rehace sola): cada celda añade las unidades y los segundos medidos, cuántas mediciones y de cuántos días, y la más grande, que no cuenta; dos personas que midieron las mismas compras cuentan una vez. Cada respuesta de `/api/guild/sync` añade `estado` (por mercado del envío, cuántos suben y cuántas personas aportan) y `subidor.ultima`, la versión más nueva del subidor (`LATEST_UPLOADER` en `src/guild.mjs`). Esa constante solo se sube en una pull request aparte, después de adjuntar el `Subidor_Windows.zip` nuevo a la última versión, para que ninguna ventana anuncie una versión que aún no se puede descargar.

## Datos y seguridad

- Cartera de un único propietario, con contraseña en un secreto de Cloudflare. El panel de la hermandad usa claves personales aparte y nunca lee la cartera.
- Sesión firmada de ocho horas, cookie HttpOnly/Secure/SameSite y protección CSRF en escrituras del navegador.
- Límite de intentos de acceso persistente. Cambiar la contraseña o el secreto opcional `SESSION_SECRET` invalida las sesiones anteriores.
- Los tokens del PC se guardan únicamente como hashes; no se incluyen en las exportaciones.
- Estado y copia previa divididos en fragmentos UTF-8 de hasta 512 KiB, con sustitución atómica. No se coloca un JSON grande en una fila que supere el límite SQLite de Cloudflare.
- Esta versión limita el estado de una cuenta a 16 MiB. Es un límite de esta implementación, no la capacidad total de Cloudflare. Si se supera se rechaza la escritura sin borrar los datos existentes; se deberá ampliar el modelo de almacenamiento antes de seguir importando.
- Se conserva la última captura de ofertas y un histórico independiente. Una captura anterior no reemplaza observaciones más recientes. No se borran movimientos ni históricos automáticamente.
- Exporta una copia JSON después de sesiones importantes. No dependas exclusivamente del almacenamiento del navegador: la cuenta está en la base de Cloudflare.

## Alcance de Auctioneer y de las recomendaciones

Compatible con el esquema inspeccionado de NoobyGains/Auctioneer-Forever 12.x. Otros addons llamados Auctioneer o Auctionator no son intercambiables.

El histórico contiene mínimos y máximos por hora; no son ofertas actuales. El puente registra observaciones parciales con su propia fecha por objeto. No hay profundidad al precio mínimo ni ventas confirmadas de terceros. Se propone como máximo una unidad de prueba cuando se cumple el filtro de reventa. El ROI inicial del 20% es editable y no constituye rentabilidad prometida.

La pestaña Estrategia contiene cálculo manual de reventa, fabricación y NPC. No incluye un catálogo de recetas o de precios de vendedores verificado en el juego. El resultado de un desencantado es aleatorio y exige valorar los rendimientos antes de usar una estimación.

El puente sigue siendo experimental y necesita validación dentro del cliente real. Lee su guía en `addon/EspeculadorBridge/LEEME.md`.

## Comprobar el proyecto

```text
npm test
python -m unittest discover -s pc_sync -p "test_*.py"
node scripts/prepare-downloads.mjs
node scripts/bundle-dashboard.mjs
```

Las pruebas del backend usan SQLite real de Node y llamadas HTTP en proceso, con un adaptador de la API de almacenamiento de Cloudflare. No equivalen por sí solas a ejecutar `wrangler dev` o a validar un despliegue real. El bundle opcional de `dashboard-deploy/` incrusta los assets para una publicación alternativa; el proyecto fuente normal usa el binding `ASSETS`.

Fuentes oficiales: [assets](https://developers.cloudflare.com/workers/static-assets/binding/), [SQLite Durable Objects](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/), [límites](https://developers.cloudflare.com/durable-objects/platform/limits/) y [secretos](https://developers.cloudflare.com/workers/configuration/secrets/).
