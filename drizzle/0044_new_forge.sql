DROP VIEW `patients_view`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_patientAdmissions` (
	`file_number` text PRIMARY KEY NOT NULL,
	`patient_id` integer,
	`diagnosis` text,
	`admission_date` integer,
	`admission_notes` text,
	`insured` integer,
	`referred_from` text,
	FOREIGN KEY (`patient_id`) REFERENCES `patient`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_patientAdmissions`("file_number", "patient_id", "diagnosis", "admission_date", "admission_notes", "insured", "referred_from") SELECT "id", "patient_id", "diagnosis", "admission_date", "admission_notes", "insured", "referred_from" FROM `patientAdmissions`;--> statement-breakpoint
DROP TABLE `patientAdmissions`;--> statement-breakpoint
ALTER TABLE `__new_patientAdmissions` RENAME TO `patientAdmissions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE TABLE `__new_invoices` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`patient_id` text NOT NULL,
	`from` integer NOT NULL,
	`to` integer NOT NULL,
	`period_ward` text NOT NULL,
	`issued_by` text NOT NULL,
	`issuing_department` integer NOT NULL,
	`issued_at` integer NOT NULL,
	`is_closed` integer,
	`is_cancelled` integer,
	FOREIGN KEY (`patient_id`) REFERENCES `patientAdmissions`(`file_number`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`issued_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`issuing_department`) REFERENCES `departments`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_invoices`("id", "patient_id", "from", "to", "period_ward", "issued_by", "issuing_department", "issued_at", "is_closed", "is_cancelled") SELECT "id", "patient_id", "from", "to", "period_ward", "issued_by", "issuing_department", "issued_at", "is_closed", "is_cancelled" FROM `invoices`;--> statement-breakpoint
DROP TABLE `invoices`;--> statement-breakpoint
ALTER TABLE `__new_invoices` RENAME TO `invoices`;--> statement-breakpoint
CREATE VIEW `patients_view` AS 
SELECT 
  a.file_number,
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
LEFT JOIN patientTransfers t ON a.file_number = t.patient_id AND t.is_admission = 1
LEFT JOIN patientDischarges d ON a.file_number = d.patient_id
LEFT JOIN recentWards_view r ON a.file_number = r.patient_id
;