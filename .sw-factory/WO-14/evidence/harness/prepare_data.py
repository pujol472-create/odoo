# WO-14 device scenarios: fixture data, run with `odoo-bin shell -d <db> < prepare_data.py`.
# Two sales reps (own documents only), their leads, chatter history and activities, and a
# column longer than one page.
import json

Users = env['res.users']
salesman = env.ref('sales_team.group_sale_salesman')


def rep(login, name):
    user = Users.search([('login', '=', login)])
    if not user:
        user = Users.create({'login': login, 'name': name, 'email': f'{login}@example.com',
                             'group_ids': [(4, salesman.id)]})
    user.password = login
    return user


rep1, rep2 = rep('rep1', 'Rita Rep'), rep('rep2', 'Ray Rep')
env.ref('base.user_admin').password = 'admin'
stages = env['crm.stage'].search([('is_won', '=', False)], order='sequence', limit=3)
todo = env.ref('mail.mail_activity_data_todo')
call = env.ref('mail.mail_activity_data_call')

# a fresh start: no offline enrollment, command queue or WO14 lead from an earlier run
env['res.users.offline.keyring'].sudo().search([('user_id', 'in', (rep1 | rep2).ids)]).unlink()
Lead = env['crm.lead']
Lead.search([('name', 'like', 'WO14 ')]).unlink()


def lead(name, user, stage, revenue, **values):
    return Lead.create({'name': f'WO14 {name}', 'type': 'opportunity', 'user_id': user.id,
                        'stage_id': stage.id, 'expected_revenue': revenue, 'priority': '1', **values})


viewed = lead('Acme viewed', rep1, stages[1], 10000, description='<p>Met the buyer at the fair.</p>')
# older history than one chatter page
for n in range(40):
    viewed.with_user(rep1).message_post(body=f'Earlier note {n:02d}', message_type='comment', subtype_xmlid='mail.mt_note')
for body in ('First call: interested in 50 seats.', 'Sent the brochure.', 'Asked for a demo next month.'):
    viewed.with_user(rep1).message_post(body=body, message_type='comment', subtype_xmlid='mail.mt_note')
viewed.with_user(rep1).activity_schedule(activity_type_id=call.id, summary='Call back about the demo',
                                         date_deadline='2026-12-20', user_id=rep1.id, automated=False)
unseen = lead('Globex unseen', rep1, stages[1], 20000)
conflict = lead('Initech conflict', rep1, stages[1], 30000)
deleted = lead('Umbrella deleted', rep1, stages[1], 40000)
reassigned = lead('Stark reassigned', rep1, stages[1], 50000)
bulk = [lead(f'Bulk {n:03d}', rep1, stages[0], 1000 + n) for n in range(90)]
rep2_lead = lead('Wayne of rep2', rep2, stages[0], 60000)
env.cr.commit()

print(json.dumps({
    'rep1': rep1.id, 'rep2': rep2.id, 'stages': stages.ids, 'stage_names': stages.mapped('name'), 'call': call.id, 'todo': todo.id,
    'viewed': viewed.id, 'unseen': unseen.id, 'conflict': conflict.id, 'deleted': deleted.id,
    'reassigned': reassigned.id, 'bulk': len(bulk), 'rep2_lead': rep2_lead.id,
}))
