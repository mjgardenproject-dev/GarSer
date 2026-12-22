import React from 'react';
import { Link } from 'react-router-dom';
import LegalLayout, { Section } from './LegalLayout';
import { PRIVACY_PATH } from '../../../config/legal';

// Términos y condiciones (2026-10-22). Base para revisar con un abogado. Lo que dicen de dinero y
// cancelaciones es lo que hace la app: los gastos de gestión se autorizan al enviar la solicitud y
// se cobran cuando el profesional la acepta (o si el cliente cancela con menos de 24 h, aunque no la
// hubiera aceptado); si no la acepta o caduca, no se cobran; si el cliente cancela con 24 h o más se
// devuelven enteros, con menos no; si cancela el profesional tras aceptarla, se devuelven
// (cancel_booking, 20260909120000: `>= interval '24 hours'`).
//
// NADA de aquí puede depender de los ajustes de comisiones (quién paga y quién no cambia sin tocar
// código): solo se afirma lo que es cierto con cualquier configuración. Las reglas de dinero se
// verifican con scripts/commissions/verify-commissions.mjs.
//
// Sin los datos del titular (nombre, NIF, domicilio) a petición del usuario (2026-10-22): se quitó
// la sección «Quiénes somos» de aquí y «Quién es el responsable» de PrivacyPage.tsx. El contacto
// general sigue en el pie de la web (PublicFooter).

const TermsPage: React.FC = () => {
  return (
    <LegalLayout
      title="Términos y condiciones"
      intro="Estas son las condiciones para usar GarSer, la web que pone en contacto a personas que necesitan servicios de jardinería con jardineros autónomos y empresas de jardinería. Al crear una cuenta, también si entras con Google, las aceptas."
    >
      <Section id="servicio" title="1. Qué hace GarSer">
        <p>GarSer es una plataforma intermediaria. Los servicios de jardinería los prestan los profesionales (jardineros autónomos y empresas), que son independientes de GarSer y responsables de su trabajo. GarSer facilita encontrar profesional, calcular el presupuesto, reservar, hablar con el profesional y gestionar la reserva.</p>
        <p>Los profesionales pasan una revisión antes de aparecer a los clientes y, para ofrecer tratamientos con productos químicos, deben tener su carnet de aplicador de productos fitosanitarios aprobado y en vigor.</p>
      </Section>

      <Section id="cuenta" title="2. Tu cuenta">
        <ul className="list-disc space-y-1 pl-5">
          <li>Tienes que ser mayor de 18 años y dar datos verdaderos.</li>
          <li>Puedes entrar con tu correo y contraseña o con tu cuenta de Google. Si entras con Google y ya tenías cuenta con ese correo, se usa la misma cuenta.</li>
          <li>Eres responsable de lo que se haga con tu cuenta: no compartas tu contraseña.</li>
          <li>Puedes cerrar tu cuenta cuando quieras desde «Mi cuenta».</li>
        </ul>
      </Section>

      <Section id="reservas" title="3. Cómo funciona una reserva">
        <ul className="list-disc space-y-2 pl-5">
          <li>El presupuesto se calcula con los precios de cada profesional y lo que nos indicas (medidas, fotos, estado del jardín). Si al llegar el trabajo no coincide con lo descrito, el profesional puede proponerte otro precio o duración, y tú decides si lo aceptas.</li>
          <li>En algunos servicios el precio te lo da el propio profesional: le mandas fotos, te contesta en un máximo de 24 horas y su presupuesto vale 7 días. Pedirlo no cuesta nada ni te obliga a reservar. Si lo aceptas, eliges día y hora entre sus huecos y la reserva queda confirmada al pagar los gastos de gestión.</li>
          <li>En el resto de servicios, tu reserva es una solicitud hasta que el profesional la acepta. Si no la acepta a tiempo, caduca.</li>
          <li>El profesional puede proponerte otra fecha; la reserva solo cambia si la aceptas.</li>
          <li>Al terminar, te pediremos que confirmes que el trabajo se hizo. Si hay un problema, puedes abrir una incidencia desde la reserva.</li>
        </ul>
      </Section>

      <Section id="pagos" title="4. Precios y pagos">
        <ul className="list-disc space-y-2 pl-5">
          <li><strong>El precio del servicio</strong> se paga directamente al profesional cuando termina el trabajo, por el medio que acordéis.</li>
          <li><strong>Los gastos de gestión de GarSer</strong>, cuando una reserva los tiene, se pagan con tarjeta a través de Stripe. Se autorizan al enviar la solicitud y se cobran cuando el profesional la acepta. Si no la acepta o caduca, no se cobran. Si cancelas con menos de 24 horas de antelación, se cobran aunque no la hubiera aceptado todavía.</li>
          <li>El importe de los gastos de gestión, o que la reserva no los tiene, depende del tipo de reserva y se te muestra siempre antes de confirmarla. No se cobra nada que no hayas visto antes de reservar.</li>
        </ul>
      </Section>

      <Section id="cancelaciones" title="5. Cancelaciones y devoluciones">
        <ul className="list-disc space-y-2 pl-5">
          <li>Si cancelas <strong>con 24 horas o más</strong> de antelación al inicio del servicio, te devolvemos los gastos de gestión enteros (o no se llegan a cobrar).</li>
          <li>Si cancelas <strong>con menos de 24 horas</strong>, los gastos de gestión no se devuelven.</li>
          <li>Si el profesional cancela una reserva que ya había aceptado, te devolvemos los gastos de gestión.</li>
          <li>Si hay una incidencia con el servicio, la revisamos y, si procede, devolvemos los gastos de gestión. El precio del servicio lo resuelves con el profesional.</li>
        </ul>
      </Section>

      <Section id="profesionales" title="6. Si eres profesional">
        <ul className="list-disc space-y-2 pl-5">
          <li>Tu solicitud se revisa antes de que aparezcas a los clientes. Mantén al día tus datos, tus precios, tu zona y tu horario.</li>
          <li>Haz los trabajos que aceptas, en la fecha acordada y con el precio de la reserva (o el que el cliente acepte si propones otro).</li>
          <li>Para los tratamientos con productos químicos necesitas tu carnet de aplicador aprobado y en vigor. Si caduca, dejarás de poder hacerlos hasta que se apruebe el renovado. En una empresa, cada persona que aplica tiene que tener el suyo.</li>
          <li>Eres responsable de cumplir tus obligaciones fiscales, laborales y de seguros.</li>
          <li>Si cancelas una reserva aceptada, el cliente recupera los gastos de gestión y recibes una valoración negativa automática.</li>
        </ul>
      </Section>

      <Section id="normas" title="7. Normas de uso">
        <ul className="list-disc space-y-1 pl-5">
          <li>Usa GarSer de buena fe: nada de datos falsos, suplantaciones ni contenidos ofensivos o ilegales.</li>
          <li>Las valoraciones tienen que ser sinceras y sobre un servicio real.</li>
          <li>Podemos retirar contenidos que incumplan estas normas y suspender o cerrar las cuentas que las incumplan.</li>
        </ul>
      </Section>

      {/* ⚠️ Revisión por un abogado recomendada (decisión del dueño, 2026-11-17, QA-170): GarSer limita al
          máximo su responsabilidad como plataforma de intermediación. Los textos son fáciles de cambiar. */}
      <Section id="fitosanitarios" title="8. Tratamientos con productos fitosanitarios">
        <ul className="list-disc space-y-2 pl-5">
          <li>Los tratamientos con productos fitosanitarios (insecticidas, fungicidas, herbicidas y similares) los aplica un profesional con carnet de aplicador en vigor, y cumpliendo el Real Decreto 1311/2012 sobre el uso sostenible de estos productos.</li>
          <li>El producto que se usa, la dosis, las precauciones, los plazos de seguridad y la forma de aplicarlo los decide y los asume el profesional que hace el tratamiento. GarSer no los decide, no los supervisa y no inspecciona el trabajo.</li>
          <li>GarSer solo gestiona la reserva y comprueba que el profesional ha subido un carnet que parece vigente; eso no es una garantía sobre cómo se aplica el tratamiento.</li>
          <li>Si te preocupa algún producto (mascotas, niños, huerto, personas sensibles), díselo al profesional antes y pregúntale por el producto y por cuándo puedes volver a usar la zona.</li>
        </ul>
      </Section>

      <Section id="responsabilidad" title="9. Responsabilidad">
        <p>GarSer es un servicio de intermediación de la sociedad de la información (Ley 34/2002): pone en contacto a clientes y profesionales y gestiona la reserva. No presta los servicios de jardinería y no es parte del contrato de servicio entre el cliente y el profesional: de cada trabajo, de su resultado, de los productos usados y de los daños que pudiera causar responde el profesional que lo hace. GarSer pone los medios para que la plataforma funcione bien y con seguridad. Nada de lo dicho limita los derechos que te da la ley como consumidor.</p>
      </Section>

      <Section id="datos" title="10. Tus datos">
        <p>Cómo tratamos tus datos está en la <Link className="font-semibold text-emerald-700 underline" to={PRIVACY_PATH}>Política de privacidad</Link>.</p>
      </Section>

      <Section id="ley" title="11. Cambios y ley aplicable">
        <p>Si cambiamos estas condiciones, actualizaremos la fecha de arriba y te avisaremos si el cambio es importante. Se rigen por la ley española. Si eres consumidor, puedes reclamar ante los tribunales de tu domicilio.</p>
      </Section>
    </LegalLayout>
  );
};

export default TermsPage;
