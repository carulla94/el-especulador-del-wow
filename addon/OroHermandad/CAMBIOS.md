# Cambios de Oro de Hermandad

## 0.6.1 (2026-12-10)

- **Reino de la hermandad:** los addons de una hermandad se ponen de acuerdo solos en el reino del mercado (el menor de los que usan sus miembros), así que una hermandad que había quedado partida en dos mercados vuelve a compartir precios en uno; quien cambia lo ve una vez en el chat, tus otros personajes de esa hermandad lo usan enseguida, lo guardado con el reino de antes se queda, un reino puesto a mano con `/oro reino` no cambia y `/oro reino borrar` olvida uno que no era el bueno (y ya no lo toma de los compañeros). Los compañeros que sigan con la 0.6.0 tienen que actualizar: con otro mercado, sus precios ya no llegan.

## 0.6.0 (2026-11-22)

- **Escáner propio de la subasta:** el addon escanea la subasta entera él mismo, con la hora de cada escaneo, en unos segundos y sin trabar el juego. Auctionator ya es opcional (si lo tienes, se siguen leyendo sus precios y su historial).
- **Cuándo escanear:** en las opciones, «Proponerlo al abrir la subasta» (por defecto), «Escanear cada vez que abro la subasta» o «Solo con el botón»; también con `/oro escanear auto | proponer | off`. La ventana tiene una fila con el estado del escáner y el botón **Escanear**.
- **Ventas estimadas:** dos escaneos de la misma persona con entre 30 min y 2 h de diferencia (la «pareja», que el addon te propone) miden cuántas unidades se vendieron de cada objeto vigilado. Es una estimación; se comparte con la hermandad sin nombres y llega al panel.
- **Cuándo vender en el juego:** `/oro cuando [objeto]` y el botón **Cuándo vender**: por franja de 4 horas (hora de España), si el precio suele estar alto o bajo y si se vende más o menos, la mejor franja y a qué hora poner o igualar el precio. Con pocos datos lo dice en vez de inventarlo.
- **Tus ventas:** el addon apunta, solo en tu PC, cuándo se venden tus subastas (no se comparte ni se sube; se apaga en las opciones).
- **Subasta neutral:** en Bahía del Botín, Gadgetzan y Vista Eterna (otro mercado) no se escanea ni se guardan precios.
- **Subidor del PC:** el subidor es ahora una ventana para Windows. En su PC, el botón **Guardar y subir** (o `/oro guardar`) recarga la interfaz cuando tú lo pides para que los precios lleguen al panel en segundos; el pie de la ventana dice el último envío aceptado y si el subidor no parece abierto. Quien tiene el subidor actualiza primero el addon y el subidor.
- **Historial:** hasta 2 MB para lo tuyo y 4 MB para lo de los compañeros; se guarda un escaneo cada 30 min y 8 al día por reino y facción.
- `/oro sondeo` explica el escáner, la subasta y «Cuándo vender» (solo cifras, sin nombres).
- **Reino:** WoW Forever ya no da el reino; el addon usa el último conocido (o el de tus precios guardados, o el de tu hermandad, o «Forever»), así que tus precios, la hermandad y el panel siguen como antes. `/oro reino` lo enseña y, si tu hermandad usa otro, lo cambia (con las mismas mayúsculas).

## 0.5.1 (2026-11-18)

- El pescado también se comparte con la hermandad; tope de lo de los compañeros a 3 MB.

## 0.5.0 (2026-11-18)

- Pesca: se vigilan el pescado, lo que se cocina con él y los aceites (161 objetos).

## 0.4.0 (2026-11-04)

- Precios compartidos con la hermandad, invisibles, para que el panel se alimente con los escaneos de todos.

## 0.3.1 (2026-11-04)

- Lista vigilada ampliada a 114 objetos.

## 0.3.0 (2026-11-03)

- Historial de precios y modo Especular.

## 0.2.1 (2026-11-03)

- Correcciones de la revisión.
