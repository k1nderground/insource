import { exportOrganizationRatings } from '../ratings/index.js';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

/** Explicit administrative export projection. Secrets and unrelated tenant records are excluded. */
export async function exportData(tx: PoolConnection, organization: string) {
  const datasets: Record<string, Record<string, unknown>[]> = {};
  async function read(name: string, sql: string) {
    const [rows] = await tx.execute<RowDataPacket[]>(sql, [organization]);
    datasets[name] = rows;
  }
  await read(
    'Организация',
    'SELECT id,public_id,name,status,director_user_id,created_at,archived_at FROM organizations WHERE id=?',
  );
  await read(
    'Настройки',
    'SELECT organization_id,client_connection_mode,client_registration_enabled,timezone,accepts_common_tickets FROM organization_settings WHERE organization_id=?',
  );
  await read(
    'Пользователи',
    `SELECT DISTINCT u.id,u.public_id,u.role,u.email,u.first_name,u.last_name,u.phone,u.company_name,u.status,u.created_at
    FROM users u JOIN organizations o ON o.id=?
    WHERE u.id=o.director_user_id OR EXISTS(SELECT 1 FROM organization_employees e WHERE e.organization_id=o.id AND e.user_id=u.id)
    OR EXISTS(SELECT 1 FROM organization_clients c WHERE c.organization_id=o.id AND c.client_user_id=u.id)`,
  );
  await read(
    'Сотрудники',
    'SELECT id,organization_id,user_id,employee_status,activated_at,deactivated_at FROM organization_employees WHERE organization_id=?',
  );
  await read(
    'Клиенты',
    'SELECT id,organization_id,client_user_id,connection_status,created_at FROM organization_clients WHERE organization_id=?',
  );
  await read(
    'Категории',
    'SELECT id,name,is_active FROM ticket_categories WHERE organization_id=?',
  );
  await read(
    'Подписки',
    'SELECT s.id,s.tariff_id,s.tariff_version_id,s.status,s.starts_at,s.ends_at,s.remaining_seconds,s.trial_granted,s.is_current FROM subscriptions s WHERE organization_id=?',
  );
  await read(
    'Условия тарифа',
    'SELECT DISTINCT v.id,v.name,v.version_number,v.billing_period,v.price,v.currency,v.employee_limit,v.features FROM tariff_versions v JOIN subscriptions s ON s.tariff_version_id=v.id WHERE s.organization_id=?',
  );
  await read(
    'История подписок',
    'SELECT h.* FROM subscription_history h WHERE h.organization_id=?',
  );
  await read(
    'Платежи',
    'SELECT id,subscription_id,provider_code,provider_payment_id,amount,currency,status,confirmed_at,created_at FROM payments WHERE organization_id=?',
  );
  await read(
    'Возвраты',
    'SELECT id,payment_id,amount,currency,status,reason,created_at,processed_at FROM refunds WHERE organization_id=?',
  );
  await read(
    'Тикеты',
    'SELECT id,public_id,client_user_id,title,description,ticket_type,priority,status,category_id,desired_deadline,current_assignee_user_id,created_at,accepted_at,completed_at,closed_at,closed_reason,parent_ticket_id FROM tickets WHERE organization_id=?',
  );
  await read(
    'Назначения',
    'SELECT a.* FROM ticket_assignments a JOIN tickets t ON t.id=a.ticket_id AND t.organization_id=a.organization_id WHERE t.organization_id=?',
  );
  await read(
    'История тикетов',
    'SELECT h.* FROM ticket_status_history h JOIN tickets t ON t.id=h.ticket_id WHERE t.organization_id=?',
  );
  await read(
    'Сообщения',
    'SELECT m.id,m.public_id,m.ticket_id,m.sender_user_id,m.sender_role_snapshot,m.sender_name_snapshot,m.message_type,m.body,m.created_at FROM chat_messages m JOIN tickets t ON t.id=m.ticket_id WHERE t.organization_id=?',
  );
  await read('Архив', 'SELECT h.* FROM organization_archive_history h WHERE organization_id=?');
  await read(
    'Аудит',
    'SELECT id,actor_user_id,actor_role_snapshot,action_key,entity_type,entity_id,reason,result,created_at FROM audit_logs WHERE organization_id=?',
  );
  const ratingData = await exportOrganizationRatings(tx, organization);
  datasets['Оценки клиентов'] = ratingData.ratings;
  datasets['История оценок'] = ratingData.history;
  const [attachments] = await tx.execute<RowDataPacket[]>(
    'SELECT a.id,a.public_id,a.original_filename,a.storage_key,a.mime_type,a.file_size_bytes,a.message_id,m.ticket_id FROM message_attachments a JOIN chat_messages m ON m.id=a.message_id JOIN tickets t ON t.id=m.ticket_id WHERE t.organization_id=?',
    [organization],
  );
  datasets['Вложения'] = attachments.map((file) => ({
    id: file.id,
    public_id: file.public_id,
    original_filename: file.original_filename,
    mime_type: file.mime_type,
    file_size_bytes: file.file_size_bytes,
    message_id: file.message_id,
    ticket_id: file.ticket_id,
  }));
  return { datasets, attachments };
}
