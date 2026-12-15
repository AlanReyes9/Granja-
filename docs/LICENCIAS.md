# Licencias de Nexus Farmer

Nexus Farmer necesita un **serial** para funcionar:

- Los seriales los creas tú en el **panel de licencias** (una página web) o con la herramienta de línea de comandos.
- Cada serial queda **atado al primer equipo que lo activa**. En otro PC sale "Este serial ya está activado en otro equipo".
- Al crear cada serial eliges su duración: días desde la activación, hasta una fecha o permanente.
- Desde el panel puedes **renovar**, **revocar** y **liberar** un serial (para que el cliente lo pase a otro PC).
- La app comprueba el serial con el servidor al abrirse y cada 6 horas. Sin internet sigue funcionando hasta 7 días.
- La respuesta del servidor va **firmada digitalmente** con tu clave privada. La app solo lleva la clave pública, así que nadie puede fabricar una activación falsa ni montar un servidor falso.

> Las **claves sin conexión** están desactivadas: la app no las acepta, el panel no las ofrece y la herramienta se niega a generarlas. Para volver a usarlas habría que poner `OFFLINE_KEYS = true` en `src/main/licensing/config.js`. No es recomendable, porque no se pueden revocar.

---

## 1. Crear tus claves (una sola vez)

Necesitas Node.js 22 y una copia del repositorio en tu PC:

```bash
npm install
node tools/licencias.mjs claves
```

- La **clave privada** se guarda en `licencias-privado/clave-privada.txt`. Esa carpeta no se sube a GitHub.
  - Haz una copia de seguridad.
  - No la compartas: quien la tenga puede activar copias de la app.
- La **clave pública** se escribe en `src/main/licensing/config.js`.

## 2. Servidor y panel en Vercel con base de datos Neon (una sola vez)

Todo vive en un único proyecto de Vercel cuya carpeta raíz es `admin/`:

- `admin/index.html`, `admin.js`: el **panel de licencias** (página web).
- `admin/api/licencias.js`: el **servidor de activación** al que llama la app (`/api/licencias`).
- `admin/api/panel.js`: la API del panel (`/api/panel`), con su propio inicio de sesión.
- Los datos (seriales, clientes y administradores) están en **Neon** (Postgres). Las tablas se crean solas la primera vez.

1. En Vercel, en el proyecto: **Storage → Create Database → Neon** y conéctala al proyecto (todos los entornos). Eso crea la variable `DATABASE_URL`.
2. En **Settings → Environment Variables**, añade `LICENSE_PRIVATE_KEY` (tipo *Sensitive*) con el contenido de `licencias-privado/clave-privada.txt`.
3. Crea tu usuario administrador en Neon (SQL Editor de Neon), con la contraseña cifrada con bcrypt:

   ```bash
   node -e "import('bcryptjs').then(b=>b.default.hash(process.argv[1],11)).then(console.log)" 'tu-contraseña'
   ```

   ```sql
   insert into admins (email, password_hash) values ('tu-correo@ejemplo.com', '<el hash que sale arriba>');
   ```

4. La app ya apunta a `https://nexus-farmer-licencias.vercel.app/api/licencias` (`SERVER_URL` en `src/main/licensing/config.js`). Si usas otra dirección:

   ```bash
   node tools/licencias.mjs servidor https://<tu-proyecto>.vercel.app/api/licencias
   ```

> **Versiones antiguas de la app.** Las que se compilaron antes del cambio llaman a la función de Supabase (`supabase/functions/licencias`). Esa función ahora solo **reenvía** las peticiones a Vercel, así que siguen funcionando con los datos de Neon. Cuando todos tus clientes tengan la versión nueva, puedes apagar el proyecto de Supabase.

## 3. Panel de licencias (página web)

- **Resumen:** totales por estado, seriales que caducan pronto y últimas activaciones.
- **Seriales:** crear (para un cliente existente o nuevo, en lote), buscar, filtrar, copiar, renovar, liberar equipo, revocar o reactivar, y eliminar los que nunca se activaron.
- **Clientes:** alta, edición y baja, y sus seriales.
- **Cambiar contraseña** del administrador (abajo a la izquierda).

Seguridad: solo los emails de la tabla `admins` pueden entrar; la sesión caduca a las 12 horas; tras 5 contraseñas incorrectas se bloquea ese email 15 minutos; los datos solo se leen y cambian desde el servidor, nunca directamente desde la página.

## 4. Herramienta de línea de comandos (opcional)

Hace lo mismo que el panel desde la terminal. Necesita `licencias-privado/.env` con la cadena de conexión de Neon (en Vercel: Storage → tu base → `DATABASE_URL`):

```
DATABASE_URL=postgresql://...
```

| Comando | Qué hace |
|---|---|
| `crear --dias 30 --cliente "Juan" --plan Pro [--cantidad 5]` | Crea seriales (o `--hasta AAAA-MM-DD`, `--permanente`) |
| `listar [texto]` / `ver NXF-…` | Consulta seriales |
| `renovar NXF-… --dias 30` | Amplía la suscripción |
| `liberar NXF-…` | Lo desata del PC actual |
| `revocar NXF-…` / `reactivar NXF-…` | Bloquea o desbloquea |

## 5. Qué comprueba la app

- La firma es tuya: una activación inventada o modificada se rechaza.
- La licencia es para este equipo: el ID de equipo sale del identificador de Windows (MachineGuid).
- No ha caducado (según la hora del servidor en la última comprobación) y el reloj del PC no se ha atrasado.
- El servidor confirma, al abrir la app y cada 6 horas, que el serial sigue activo y atado a este PC.

Sin licencia, el proceso principal de la app rechaza todas las funciones y no arranca ni los dispositivos, ni el programador, ni la API.

## 6. Límites

- **Reinstalar Windows** cambia el ID de equipo. Libera el serial en el panel y el cliente lo vuelve a activar.
- **Ninguna protección en el lado del cliente es irrompible.** Alguien con conocimientos podría modificar el programa instalado para saltarse la comprobación. La firma impide fabricar activaciones, pero no impide parchear la app. El ejecutable desactiva las formas más fáciles de inyectar código (ejecutar Electron como Node, `--inspect`, `NODE_OPTIONS`).
- Cambiar de clave privada invalida todas las activaciones. Los clientes tendrían que volver a activar (sus seriales siguen valiendo).
