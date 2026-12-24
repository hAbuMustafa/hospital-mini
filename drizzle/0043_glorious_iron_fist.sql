DROP VIEW `patients_view`;
--> statement-breakpoint

CREATE TABLE `patient` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text,
	`id_type` text,
	`id_number` text,
	`gender` integer,
	`birthdate` integer,
	`nationality` text DEFAULT 'EG'
);
--> statement-breakpoint

INSERT INTO `patient` (`name`, `id_type`, `id_number`, `gender`, `birthdate`, `nationality`)
SELECT 
  name,
  id_type,
  id_number,
  gender,
  birthdate,
  nationality
FROM (SELECT
  MIN(id) id,
  name,
  id_type,
  id_number,
  gender,
  birthdate,
  nationality,
  admission_date
FROM patientAdmissions
WHERE id_number != ''
GROUP BY id_number
  
UNION
  
Select
  MIN(id) id,
  name,
  id_type,
  id_number,
  gender,
  birthdate,
  nationality,
  admission_date
FROM patientAdmissions
WHERE id_number = ''
GROUP BY name
  
ORDER BY admission_date, id);
--> statement-breakpoint

ALTER TABLE `patientAdmissions` ADD `patient_id` integer REFERENCES patient(id);
--> statement-breakpoint

UPDATE patientAdmissions
SET patient_id = (SELECT id FROM patient WHERE patient.name = patientAdmissions.name AND patient.id_number = patientAdmissions.id_number LIMIT 1);
--> statement-breakpoint

ALTER TABLE `patientAdmissions` DROP COLUMN `name`;--> statement-breakpoint
ALTER TABLE `patientAdmissions` DROP COLUMN `id_type`;--> statement-breakpoint
ALTER TABLE `patientAdmissions` DROP COLUMN `id_number`;--> statement-breakpoint
ALTER TABLE `patientAdmissions` DROP COLUMN `gender`;--> statement-breakpoint
ALTER TABLE `patientAdmissions` DROP COLUMN `birthdate`;--> statement-breakpoint
ALTER TABLE `patientAdmissions` DROP COLUMN `nationality`;--> statement-breakpoint

CREATE VIEW `patients_view` AS 
SELECT 
  a.id,
  p.name,
  p.id_type,
  p.id_number,
  a.diagnosis,
  a.admission_date,
  d.timestamp as discharge_date,
  d.reason as discharge_reason,
  t.to_ward as ward_on_admission,
  r.to_ward as ward_recent,
  a.admission_notes,
  p.gender,
  p.birthdate,
  a.insured,
  p.nationality,
  a.referred_from
FROM patientAdmissions a
LEFT JOIN patient p ON a.patient_id = p.id
LEFT JOIN patientTransfers t ON a.id = t.patient_id AND t.is_admission = 1
LEFT JOIN patientDischarges d ON a.id = d.patient_id
LEFT JOIN recentWards_view r ON a.id = r.patient_id;
