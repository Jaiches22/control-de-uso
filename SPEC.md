# Control de uso — Especificación

App personal de autocontrol del tiempo de uso en mis propios dispositivos. Un solo usuario. No monitoriza a nadie más.

Este documento es la fuente de verdad. Si algo cambia, se actualiza aquí.

## 1. Dispositivos

| Dispositivo | Sistema | Dónde se cuenta y bloquea |
|---|---|---|
| PC | Windows | Navegador Brave (extensión) + apps de escritorio (app de bandeja) |
| Portátil | Windows | Igual que el PC |
| Móvil | Android (Samsung S23) | Apps (Instagram, YouTube oficiales, etc.) y webs abiertas en Brave (también Chrome) |

El navegador del móvil se cubre desde la versión 0.6.0: la app lee la barra de direcciones de Brave (y de Chrome) con el servicio de accesibilidad y aplica todos los límites de webs y las categorías. Lo leído no sale del móvil, salvo el dominio y el tiempo, como en la extensión del ordenador. Otros navegadores y los navegadores dentro de otras apps (por ejemplo, el de Instagram) no se cubren; un navegador que no se usa (Samsung Internet) se bloquea con un límite de 0 minutos sobre su paquete (`com.sec.android.app.sbrowser`).

## 2. Funciones

### 2.1 Registro y estadísticas
- Se registra el tiempo en webs (por dominio), apps de escritorio (por proceso) y apps Android (por paquete), tengan límite o no.
- Gráficas de evolución por día, semana, mes y año dentro de la app de Windows y de la de Android. Sin correos.
- **Panel** (Windows y Android, misma pantalla): menú lateral (en el móvil, arriba), límites de hoy, cifras del periodo (tiempo total, media diaria, comparación con el periodo anterior y lo más usado), gráfica de barras apiladas por dispositivo y lista de lo más usado con su logo y el reparto por dispositivo.
- Filtros: periodo (hoy, 7 días, 30 días, 3 meses, 12 meses o fechas a mano), agrupación (automática, días, semanas, meses o años) y dispositivo.
- Cada dispositivo tiene un color fijo en las gráficas (azul, naranja y verde, paleta validada para daltonismo), asignado por orden alfabético de nombre para que no cambie al filtrar.
- **Logos y nombres:** la extensión sube el logo de cada web sacándolo de la caché de favicons del propio navegador (no se pide nada a las webs ni a terceros); la app de Windows, el icono del ejecutable; la de Android, el nombre e icono de la app. Se guardan en la tabla `app_meta` y se ven en todos los dispositivos.

- **Uso por horas** (desde la 0.6.1): el servidor reparte cada envío de uso en la hora de Madrid en que llega (tabla `usage_hourly`, solo el uso del día en curso; es aproximado porque los dispositivos envían por tandas). El panel lo muestra en la tarjeta «A qué horas», sumando el periodo y con los mismos filtros.
- **Nombres de dispositivo:** «PC», «Portátil» y «Móvil» se guardan siempre así aunque se escriban sin tilde o en minúsculas.

### 2.2 Límites diarios compartidos
- Un límite corresponde a **un servicio** o a **una categoría de webs** y tiene un único contador diario compartido entre los tres dispositivos. No hay categorías propias ni agrupaciones de servicios.
- Cada límite puede tener varios identificadores: dominios web, procesos de Windows y paquetes Android. Ejemplo: "Instagram, 12 min/día" = `instagram.com` + `com.instagram.android`.
- Al agotarse, se bloquea en todos los dispositivos hasta las 00:00 (Europe/Madrid).
- El día se calcula siempre en el servidor con la zona Europe/Madrid.

### 2.2 bis Categorías de webs
- Dos categorías: **apuestas** (`special:cat_gambling`) y **adultos** (`special:cat_adult`). Se marcan con una casilla en el formulario de límites, como Shorts.
- Listas públicas de Block List Project (licencia MIT): https://github.com/blocklistproject/Lists (`porn-nl.txt` y `gambling-nl.txt`). Se descargan al compilar cada versión (`shared/build-categories.mjs`) y van dentro de la extensión y del APK como hashes FNV-1a de 64 bits ordenados (`adult.bin`, `gambling.bin`). La comprobación es local: no se consulta a nadie qué webs visitas.
- Un dominio pertenece a una categoría si él o cualquiera de sus dominios padre está en la lista.
- **Privacidad:** de las webs de una categoría solo se registra la categoría, nunca el dominio (ni en el uso, ni en las estadísticas, ni en los logos).
- Solo webs: navegador del ordenador (extensión) y Brave/Chrome del móvil.
- Uso previsto: límite de 0 minutos (siempre bloqueado) con extras semanales configurables (por ejemplo, 3 usos de 20 minutos).

### 2.2 ter Bloqueo nocturno (0.8.0)
- Casilla por límite: «Bloquear de 23:30 a 8:00 (noches de domingo a jueves)». Bloquea de 23:30 a 8:00, hora de Madrid, las noches de domingo a jueves (hora de irse a dormir: 23:30, desde la 0.8.1; en la 0.8.0 empezaba a las 0:00). Las noches de viernes y sábado no bloquea (fin de semana); la del domingo sí.
- Evita el «efecto 00:00» (el contador nuevo de medianoche regalaba otro límite entero esa misma noche) y marca la hora de dormir.
- Mientras dura, el límite cuenta como agotado y no se ofrecen +5 ni +10. Lo calcula cada dispositivo con su reloj.
- Activarlo es inmediato. Quitarlo pide la frase y el bloqueo sigue hasta las 8:00 del día siguiente (salvo en los 10 minutos de margen tras crear el límite).

### 2.3 YouTube Shorts
- YouTube normal no se limita.
- Web: solo las URL que contienen `/shorts/` (incluida la navegación interna sin recarga).
- Android: detección de la pantalla de Shorts dentro de la app de YouTube con el servicio de accesibilidad. Es frágil por diseño; se prueba así y se ajusta cuando YouTube cambie la interfaz.

### 2.4 Configuración
- Desde la app de Windows y la de Android: añadir, editar y borrar límites.
  - Webs: por dominio.
  - Apps de escritorio: elegidas de la lista de procesos abiertos.
  - Apps Android: elegidas de las instaladas.
- Se sincroniza sola en todos los dispositivos.
- **Regla anti-trampa:** bajar un límite, crear uno nuevo o añadirle identificadores se aplica al momento. Subir un límite, borrarlo o quitarle un identificador entra en vigor a las 00:00 (Europe/Madrid) siguientes. Los cambios pendientes se pueden cancelar.
- **Margen de corrección:** durante los 10 minutos siguientes a crear un límite se puede editar o borrar libremente (para arreglar erratas).
- La regla se aplica en el servidor: las tablas solo admiten lectura directa y toda escritura pasa por funciones.

### 2.4 bis Fricción para aflojar
- Subir los minutos de un límite o borrarlo exige teclear entera una frase larga (sin poder pegarla) que recuerda por qué se puso el límite. Además, el cambio sigue sin aplicarse hasta las 00:00.
- No hace falta durante los 10 minutos siguientes a crear el límite (margen para corregir erratas).

### 2.5 Sin pausa
No existe botón de pausa ni forma de desactivar el bloqueo desde la interfaz.

## 3. Reglas de conteo

- **Web:** solo la pestaña activa con la ventana de Brave enfocada. Se pausa tras 120 s de inactividad (`chrome.idle`), salvo que la pestaña esté reproduciendo sonido (un vídeo en marcha sigue contando).
- Un dominio incluye sus subdominios (`instagram.com` cubre `www.instagram.com`).
- **Windows:** app en primer plano. Se pausa tras 2 min sin teclado ni ratón (`GetLastInputInfo`).
- **Sin doble conteo:** cuando la ventana en primer plano es Brave, la app de escritorio no cuenta nada; lo cuenta la extensión.
- **Android:** pantalla encendida y app en primer plano.
- **Sin conexión:** cada dispositivo guarda en local lo pendiente y lo envía al volver. Mientras tanto aplica el último saldo conocido.
- **Ritmo de envío:** cada 30 s mientras hay uso, y al instante cuando se agota un límite. El bloqueo es al segundo porque la cuenta atrás se lleva en local.

## 4. Bloqueo

- **Web:** redirección a una página propia de la extensión que indica qué límite se agotó y cuándo se reinicia.
- **Apps de Windows:** ventana de aviso a pantalla completa y siempre encima mientras la app bloqueada esté en primer plano.
- **Android:** pantalla de aviso superpuesta (overlay) y vuelta al inicio.
- **Aviso previo:** notificación normal cuando queda 1 minuto. En los límites de 15 minutos o más, también a falta de 10 minutos (automático, sin casilla desde la 0.7.0), para no empezar una partida que no se va a poder acabar. Las dos ocupan la misma notificación, que se quita sola al agotarse el límite.
- Los formularios de inicio de sesión tienen un botón para ver la contraseña.

## 5. Extras

- **Extras semanales (0.9.0):** cada límite configura los suyos: «Extras a la semana: N usos de M minutos» (N de 0 a 7, 0 = sin extras; M de 1 a 120). Se piden desde la pantalla de bloqueo (extensión, móvil y Windows) con la misma pulsación larga y cuenta atrás que el +5; valen hasta las 00:00 del día en que se piden y la pantalla dice cuántos quedan esa semana (lunes a domingo, Europe/Madrid) para ese límite. Bajar usos o minutos es inmediato; subirlos pide la frase y entra en vigor a las 00:00 (salvo en los 10 minutos de margen al crear el límite). Sustituye al +10 fijo (3 usos de 10 minutos compartidos). Si un límite tiene a la vez +5 y extras semanales, la pantalla de bloqueo ofrece primero el +5.
- **+5 minutos:** solo aparece en la pantalla de bloqueo y solo en los límites marcados para ello en la configuración. Hay que mantener pulsado 5 s; después hay una cuenta atrás de 10 s cancelable. Una vez al día en total entre todos los dispositivos y todos los límites. Activar el +5 en un límite que ya existía entra en vigor a las 00:00 (regla anti-trampa). No se ofrece durante el modo foco.
- **Sugerencia de bajar límites:** quitada del panel en la 0.7.1 (a petición propia). En su lugar, un análisis mensual de uso con propuestas de mejora (tarea programada, ver «Revisiones automáticas» en el apartado de Seguridad).
- **Modo foco:** quitado del panel en la 0.7.0 (no se usaba). El servidor y los motores lo siguen respetando por compatibilidad, pero ya no se puede iniciar.
- **Exportar a CSV** todos los datos de uso (día, tipo, web o app, dispositivo, segundos), desde la pestaña Estadísticas de Windows y Android.
- **Actualizaciones automáticas:** la app de Windows y la de Android consultan GitHub Releases. Windows se actualiza sola. Android avisa con una notificación y un botón «Actualizar» en la app, y pide confirmación al instalar (limitación del sistema). La extensión se instala sin empaquetar en una carpeta que gestiona la app de Windows, que la actualiza; la extensión se recarga sola al detectar una versión nueva.

## 6. Arquitectura

### 6.1 Backend: Supabase (plan gratis, región eu-west-3, París)
- Autenticación con email y contraseña. Un único usuario; el registro de usuarios nuevos queda desactivado una vez creado.
- RLS en todas las tablas: cada fila pertenece a un usuario y solo él puede leerla o escribirla.
- Las tablas nuevas no se exponen automáticamente a la API; los permisos se conceden de forma explícita en las migraciones.
- Contador atómico mediante función RPC (`add_usage`), que suma segundos y devuelve el estado completo. Resto de funciones: `get_state`, `upsert_limit`, `delete_limit`, `cancel_pending` `get_stats` (estadísticas agregadas por día, semana, mes o año), `grant_extra`, `start_focus`, `snooze_suggestion`, `export_usage_csv`, `get_stats_range` (estadísticas por rango de fechas y dispositivo), `get_app_meta` y `put_app_meta` (nombres y logos).
- Tablas: `limits`, `limit_targets` (identificadores de cada límite), `usage` (todo el uso, para estadísticas) y `limit_usage` (contador diario de cada límite).
- Realtime para propagar al momento bloqueos, cambios de límites, modo foco y uso del +5.
- Migraciones SQL versionadas en `supabase/migrations/`.

### 6.2 Extensión de Brave
- Manifest V3, TypeScript.
- Pulsos cada 30 s (mínimo que permiten las alarmas de Manifest V3).
- Debe activarse también en ventanas privadas (modo `split`: las ventanas privadas llevan su propio contador local y suman al mismo límite).
- Incluye una página de configuración de límites web, además de las de Windows y Android.
- No tiene botón de cerrar sesión.

### 6.3 App de Windows
- App de bandeja hecha con Electron y TypeScript (carpeta `desktop/`). Comparte con la extensión la lógica de límites y la pantalla de configuración (carpeta `shared/`).
- Panel con cuatro pestañas: Hoy, Límites, Estadísticas y Extensión de Brave.
- Mira la app en primer plano una vez por segundo (llamadas a `user32`/`kernel32` con koffi) y usa el tiempo de inactividad del sistema.
- No se cuentan Brave (lo cuenta la extensión) ni piezas del propio Windows (pantalla de bloqueo, menú Inicio, búsqueda).
- El aviso de bloqueo es una ventana a pantalla completa, siempre encima y que no roba el foco: se muestra mientras la app bloqueada está en primer plano y se quita al cambiar de ventana.
- Arranca con Windows, oculta en la bandeja. No tiene opción de salir.
- Instalador `.exe` por usuario, sin permisos de administrador (sin firmar: SmartScreen avisa la primera vez).
- Se actualiza sola desde GitHub Releases (electron-updater).
- Guarda la extensión en `%LOCALAPPDATA%\ControlDeUso\extension` y la actualiza con cada versión de la app; la extensión detecta el cambio y se recarga sola. La extensión tiene un identificador fijo (`key` en el manifiesto), así que no pierde la sesión al actualizarse.
- Limitación: las apps de la Microsoft Store pueden aparecer con el nombre de su contenedor (`applicationframehost.exe`).

### 6.4 App de Android
- Kotlin, sin librerías externas (carpeta `android/`). La pantalla es un WebView con el mismo panel que la app de Windows (`shared/`), conectado al motor nativo: Hoy, Límites, Estadísticas y Permisos.
- Un servicio de accesibilidad hace todo el trabajo: sabe qué app está en primer plano, detecta la pantalla de Shorts, muestra el aviso y vuelve al inicio. Android lo arranca solo al encender el móvil.
- Solo se cuenta con la pantalla encendida y desbloqueada. No se cuentan el lanzador, el teclado ni la interfaz del sistema.
- **Shorts:** se busca en la pantalla de YouTube el reproductor de Shorts por sus identificadores internos (`reel_recycler`, `reel_player…`, `reel_watch…`). Es frágil por diseño; la pestaña Permisos muestra si se detecta y qué pistas se ven, para ajustarlo cuando YouTube cambie.
- **Bloqueo:** aviso a pantalla completa unos segundos y vuelta al inicio. Si el límite es solo de Shorts, primero se pulsa «atrás» para salir de Shorts sin cerrar YouTube; si sigue en Shorts, se vuelve al inicio.
- Notificación de aviso cuando queda 1 minuto (y a los 10 minutos en los límites de 15 minutos o más). No hay notificación permanente (se quitó a petición propia: no aportaba nada).
- Sincronización por consulta, sin conexión permanente: al cambiar de app, cada 30 s mientras hay uso, cada 15 s mientras la app en primer plano tiene límite, y al momento cuando se agota. Un bloqueo o un modo foco iniciado en otro dispositivo tarda como mucho 15 s en llegar al móvil.
- Permisos que necesita: accesibilidad (con «Permitir ajustes restringidos», por instalarse fuera de Play Store), notificaciones y quedar sin restricción de batería. No necesita acceso a datos de uso ni permiso de superposición: el aviso lo dibuja el propio servicio de accesibilidad.
- APK firmado siempre con la misma clave para que las actualizaciones se instalen encima. La clave vive en el secreto `ANDROID_KEYSTORE_BASE64` del repositorio.

### 6.5 Compilación y publicación
- GitHub Actions compila el instalador de Windows, el APK y el zip de la extensión y los publica en Releases.
- Secretos del repositorio: `SUPABASE_URL` y `SUPABASE_ANON_KEY` (se inyectan al compilar) y `ANDROID_KEYSTORE_BASE64` (firma del APK). `SUPABASE_ANON_KEY` contiene la clave *publishable* del proyecto, que es el nombre actual de la clave anon.
- Se publica una versión al cambiar el archivo `VERSION` en `main`; el workflow crea la etiqueta `vX.Y.Z` y la release.
- El repositorio es público: **nunca se suben claves ni contraseñas**. La contraseña de la base de datos solo la tiene el dueño y no se usa en ningún sitio del proyecto.
- La clave anon acaba dentro de los instaladores públicos. Es una clave pensada para ser pública: la privacidad de los datos la garantizan RLS y el registro cerrado.

## 6 bis. Seguridad

- **Base de datos:** RLS en todas las tablas; las tablas solo admiten lectura del propio usuario y toda escritura pasa por funciones `security definer` con `search_path` vacío que comprueban `auth.uid()`. Las funciones internas no son ejecutables desde la API. Registro de usuarios cerrado. Revisado en producción el 2026-11-16.
- **Extensión:** solo atiende mensajes de sus propias páginas; no tiene scripts en webs ni acepta mensajes externos. La página de bloqueo solo enlaza a direcciones `http(s)`.
- **App de Windows:** ventanas con `contextIsolation`, `sandbox` y CSP; no pueden navegar fuera de sus páginas ni abrir ventanas; el IPC solo responde a las dos páginas propias. Fusibles de Electron: sin `RunAsNode`, sin `NODE_OPTIONS`, sin `--inspect` y solo carga la app desde el `asar` (se comprueba al compilar). Los ganchos de prueba (variables `CDU_*`) no hacen nada en la app instalada. Sesión cifrada con la cuenta de Windows.
- **App de Android:** el WebView no accede a archivos y no puede salir de las páginas del panel; el puente nativo solo responde a ellas. Sin copia de seguridad de datos. Las actualizaciones solo se instalan si están firmadas con la misma clave.
- **Compilación:** permisos mínimos en GitHub Actions (solo el paso de publicar puede escribir) y acciones fijadas a un commit concreto. La clave de firma de Android solo existe en el secreto del repositorio y en la copia del dueño.
- **Riesgo principal:** quien controle la cuenta de GitHub puede publicar una actualización que se instala sola en Windows. La cuenta de GitHub (y la de Supabase) deben tener verificación en dos pasos.

### Revisiones automáticas
- **Seguridad** (día 2 de cada mes, 11:17, en la nube): dependencias y código; publica un parche si hace falta.
- **Análisis de uso** (día 2 de cada mes, 20:13, en el PC con Chrome): lee los datos del mes en Supabase (solo lectura), los compara con el mes anterior y propone dónde mejorar. Nunca cambia límites.

## 7. Limitaciones conocidas

- Otros navegadores de Windows (por ejemplo, Edge) no cuentan ni bloquean webs. Se puede poner un límite a ese navegador como app de escritorio.
- La detección de Shorts en Android puede romperse con actualizaciones de YouTube.
- Sin conexión, el límite compartido no se puede garantizar entre dispositivos: se concilia al reconectar.
- Es autocontrol: se puede saltar desinstalando la app o la extensión. No se intenta impedir.

## 8. Fases

Cada fase termina con algo instalable y con instrucciones paso a paso.

1. Supabase (esquema, RLS, RPC, Realtime) + extensión de Brave con límites y bloqueo.
2. App de Windows: apps de escritorio, inactividad, overlay, configuración, estadísticas e instalador de la extensión.
3. App de Android: conteo, overlay, detección de Shorts y configuración.
4. Extras: +5 min, sugerencias, foco, CSV, gráficas completas y actualizaciones automáticas.

## 9. Registro de decisiones

| Fecha | Decisión |
|---|---|
| 2026-11-14 | Subir o borrar un límite entra en vigor a las 00:00; bajarlo, al momento. |
| 2026-11-14 | Un límite = un servicio con varios identificadores; sin categorías. |
| 2026-11-14 | No se cubre el navegador del móvil (cambiado el 2026-11-28). |
| 2026-11-14 | Pulsos de la extensión cada 30 s; login con email y contraseña. |
| 2026-11-14 | App de Windows con Electron en lugar de C#/.NET: comparte código ya probado con la extensión, se puede probar automáticamente antes de publicar y trae actualización automática. A cambio ocupa más (instalador de unos 90 MB y más memoria). |
| 2026-11-14 | Un límite no puede llevar youtube.com y Shorts a la vez: youtube.com ya incluye Shorts. |
| 2026-11-14 | Android sin Jetpack Compose ni UsageStatsManager: panel compartido en un WebView y todo el conteo desde el servicio de accesibilidad. Menos permisos que conceder y la misma pantalla en móvil y ordenador. |
| 2026-11-15 | Fuera la notificación permanente de Android. Activar el +5 en un límite existente espera a las 00:00. |
| 2026-11-16 | Panel nuevo inspirado en StayFree (diseño propio, no una copia), con colores por dispositivo, filtros de fechas y dispositivo, y logos. Frase obligatoria para subir o borrar un límite. |
| 2026-11-16 | Revisión de seguridad: Electron 45 (la 39 ya no recibía parches), fusibles, aislamiento de ventanas y WebView, permisos mínimos en CI. |
| 2026-11-14 | Android sincroniza por consulta periódica en lugar de Realtime, para no mantener una conexión abierta gastando batería. |
| 2026-11-14 | Margen de 10 minutos para corregir un límite recién creado. Un vídeo con sonido sigue contando aunque no se toque teclado ni ratón. |
| 2026-11-14 | Proyecto de Supabase en París (eu-west-3), con RLS automático y sin exposición automática de tablas. |
| 2026-11-28 | Categorías de webs (apuestas y adultos) con listas públicas, comprobadas en local y sin registrar el dominio. +10 minutos una vez a la semana. El navegador del móvil (Brave, y Chrome) pasa a cubrirse con todos los límites de webs. |
| 2026-11-29 | Aviso opcional de 10 minutos por límite. Uso por horas en el panel. Nombres de dispositivo unificados (Portatil → Portátil). YouTube normal sigue sin límite: lo usa también para aprender. |
| 2026-12-02 | Revisión de seguridad mensual: sin vulnerabilidades en lo que llega a los dispositivos ni regresiones en el código nuevo; Electron 45.3 → 45.6 (parches de seguridad de Chromium). |
| 2026-12-07 | Simplificación: el +10 semanal pasa a 3 usos por semana; el aviso de 10 minutos es automático en límites de 15 minutos o más (sin casilla); se quita el modo foco. Se mantiene el +5 diario. Samsung Internet se bloquea con un límite de 0 minutos. |
| 2026-12-07 | Fuera las sugerencias de bajar límites del panel; se sustituyen por un análisis mensual de uso. El +10 se activa solo en los límites que se marquen (como hasta ahora). |
| 2026-12-07 | Bloqueo nocturno por límite: de 0:00 a 8:00, las mañanas de lunes a viernes. Quitarlo espera hasta las 8:00 del día siguiente. Sustituye a la mejora pendiente de horarios por franjas, más sencillo. |
| 2026-12-07 | El bloqueo nocturno empieza a las 23:30 (hora a la que quiere irse a dormir), no a las 0:00. |
| 2026-12-28 | Extras semanales configurables por límite (N usos de M minutos) en lugar del +10 fijo de 3×10 compartido. El +5 diario se mantiene. |
| 2026-12-28 | Limpieza: la 0.9.1 deja de usar el modo foco, las sugerencias, la casilla del aviso y las columnas del +10 fijo. La migración 0010_limpieza.sql las borra de la base de datos y se aplica cuando todos los dispositivos tengan la 0.9.1. |
