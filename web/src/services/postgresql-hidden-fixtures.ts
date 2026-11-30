import { randomInt, randomUUID } from "node:crypto";

const offset = randomInt(1000, 1000000);
const tokens = Array.from({ length: 12 }, () => randomUUID().slice(0, 12));
const completedEnrollments = randomInt(2, 21);
const largerEnrollmentCount = randomInt(22, 41);

// Each case starts with the lesson schema. Replace sample rows in one statement
// so the same constraints and foreign keys apply to both runs.
const reset = "TRUNCATE lab_enrollments, lab_students, lab_courses;";
export const postgreSqlHiddenCases = new Map([
  ["Thiết kế bảng và nạp dữ liệu", [`${reset}
    INSERT INTO lab_students VALUES (${offset + 1}, 'Học viên ${tokens[0]}'), (${offset + 2}, 'Học viên ${tokens[1]}');
    INSERT INTO lab_courses VALUES (${offset + 3}, 'Khóa ${tokens[2]}', 12), (${offset + 4}, 'Khóa ${tokens[3]}', 7);
    INSERT INTO lab_enrollments VALUES
      (${offset + 2}, ${offset + 3}, 'studying', DATE '2027-03-10'),
      (${offset + 1}, ${offset + 3}, 'completed', DATE '2027-03-10'),
      (${offset + 2}, ${offset + 4}, 'completed', DATE '2027-02-21');`,
  `${reset}
    INSERT INTO lab_students VALUES (8, 'Học viên ${tokens[9]}');
    INSERT INTO lab_courses VALUES (31, 'Khóa ${tokens[2]}', 8);`,
  `${reset}
    INSERT INTO lab_students VALUES (${offset + 8}, 'Học viên ${tokens[10]}'), (${offset + 9}, 'Học viên ${tokens[11]}');
    INSERT INTO lab_courses VALUES (31, 'Khóa ${tokens[2]}', 8);
    INSERT INTO lab_enrollments VALUES (${offset + 9}, 31, 'studying', DATE '2027-07-22');`]],
  ["Lọc dữ liệu và kết hợp bảng", [`${reset}
    INSERT INTO lab_students VALUES
      (8, 'Học viên ${tokens[4]}'), (9, 'Học viên ${tokens[5]}'), (10, 'Học viên ${tokens[6]}');
    INSERT INTO lab_courses VALUES (31, 'Khóa ${tokens[2]}', 13), (32, 'Khóa ${tokens[3]}', 6);
    INSERT INTO lab_enrollments VALUES
      (9, 31, 'studying', DATE '2027-04-11'), (9, 32, 'completed', DATE '2027-04-12');`,
  `${reset}
    INSERT INTO lab_students VALUES (8, 'Học viên ${tokens[9]}'), (9, 'Học viên ${tokens[10]}');
    INSERT INTO lab_courses VALUES (31, 'Khóa ${tokens[2]}', 8);
    INSERT INTO lab_enrollments VALUES
      (8, 31, 'studying', DATE '2027-07-02'), (9, 31, 'completed', DATE '2027-07-03');`,
  `${reset}
    INSERT INTO lab_students VALUES (11, 'Học viên ${tokens[10]}'), (12, 'Học viên ${tokens[11]}');`]],
  ["Thống kê tiến độ theo khóa", [`${reset}
    INSERT INTO lab_students VALUES (11, 'Học viên A'), (12, 'Học viên B'), (13, 'Học viên C');
    INSERT INTO lab_courses VALUES
      (41, 'Khóa ${tokens[7]}', 4), (42, 'Khóa ${tokens[8]}', 6), (43, 'Một lượt', 10), (44, 'Chưa có lượt', 8);
    INSERT INTO lab_enrollments VALUES
      (11, 41, 'completed', DATE '2027-05-01'), (12, 41, 'studying', DATE '2027-05-02'),
      (13, 41, 'studying', DATE '2027-05-03'), (12, 42, 'studying', DATE '2027-05-03'),
      (13, 42, 'studying', DATE '2027-05-04'), (11, 43, 'completed', DATE '2027-05-05');`,
  `${reset}
    INSERT INTO lab_students VALUES (8, 'Học viên ${tokens[9]}');
    INSERT INTO lab_courses VALUES (31, 'Khóa ${tokens[2]}', 8), (32, 'Khóa ${tokens[3]}', 6);
    INSERT INTO lab_enrollments VALUES (8, 31, 'completed', DATE '2027-07-05');`,
  `${reset}
    INSERT INTO lab_students VALUES (11, 'Học viên A'), (12, 'Học viên B'), (13, 'Học viên C');
    INSERT INTO lab_courses VALUES (51, 'Khóa ${tokens[10]}', 4), (52, 'Khóa ${tokens[11]}', 6);
    INSERT INTO lab_enrollments VALUES
      (11, 51, 'completed', DATE '2027-07-10'), (12, 51, 'completed', DATE '2027-07-11'),
      (13, 51, 'studying', DATE '2027-07-12'),
      (11, 52, 'completed', DATE '2027-07-12'), (13, 52, 'completed', DATE '2027-07-13');`]],
  ["Bài tổng kết — cập nhật và kiểm tra giao dịch", [`${reset}
    INSERT INTO lab_students VALUES (1, 'An'), (7, 'Học viên khác');
    INSERT INTO lab_students SELECT id, 'Học viên ' || id FROM generate_series(100, ${99 + completedEnrollments}) AS id;
    INSERT INTO lab_courses VALUES (20, 'SQL phân tích', 9), (30, 'Khóa khác', 12);
    INSERT INTO lab_enrollments VALUES
      (1, 20, 'studying', DATE '2027-06-01'), (1, 30, 'studying', DATE '2027-06-02'),
      (7, 20, 'studying', DATE '2027-06-03'), (7, 30, 'completed', DATE '2027-06-04');
    INSERT INTO lab_enrollments
      SELECT student_id, 20, 'completed', DATE '2027-06-05' FROM lab_students WHERE student_id >= 100;`,
  `${reset}
    INSERT INTO lab_students VALUES (1, 'An');
    INSERT INTO lab_courses VALUES (20, 'SQL phân tích', 9);
    INSERT INTO lab_enrollments VALUES (1, 20, 'studying', DATE '2027-08-02');`,
  `${reset}
    INSERT INTO lab_students VALUES (1, 'An');
    INSERT INTO lab_students SELECT id, 'Học viên ' || id FROM generate_series(100, ${99 + largerEnrollmentCount}) AS id;
    INSERT INTO lab_courses VALUES (20, 'SQL phân tích', 9), (30, 'Khóa khác', 12);
    INSERT INTO lab_enrollments VALUES (1, 20, 'studying', DATE '2027-08-04');
    INSERT INTO lab_enrollments
      SELECT student_id, 20, 'completed', DATE '2027-08-05' FROM lab_students WHERE student_id >= 100;
    INSERT INTO lab_enrollments
      SELECT student_id, 30, 'studying', DATE '2027-08-06' FROM lab_students WHERE student_id >= 100;`]],
]);

export const postgreSqlRandomSetups = new Map([
  ["Thiết kế bảng và nạp dữ liệu", `${reset}
    INSERT INTO lab_students SELECT n, 'Học viên ' || n FROM generate_series(101, 104) AS n;
    INSERT INTO lab_courses VALUES (51, 'Phân tích dữ liệu', 8);
    INSERT INTO lab_enrollments
      SELECT n, 51, 'studying', DATE '2028-01-01' + floor(random() * 180)::int
      FROM generate_series(101, 104) AS n;`],
  ["Lọc dữ liệu và kết hợp bảng", `${reset}
    INSERT INTO lab_students
      SELECT n, 'Học viên ' || n || '-' || floor(random() * 10000000)::int
      FROM generate_series(101, 106) AS n;
    INSERT INTO lab_courses VALUES (51, 'Phân tích dữ liệu', 8);
    INSERT INTO lab_enrollments
      SELECT student_id, 51, 'completed', DATE '2028-01-02' FROM lab_students WHERE student_id <= 103;`],
  ["Thống kê tiến độ theo khóa", `${reset}
    INSERT INTO lab_students SELECT n, 'Học viên ' || n FROM generate_series(101, 108) AS n;
    INSERT INTO lab_courses VALUES (51, 'Phân tích dữ liệu', 8), (52, 'Quản trị dữ liệu', 6);
    INSERT INTO lab_enrollments
      SELECT n, 51, CASE WHEN random() < 0.5 THEN 'completed' ELSE 'studying' END, DATE '2028-01-03'
      FROM generate_series(101, 104 + floor(random() * 5)::int) AS n;
    INSERT INTO lab_enrollments
      SELECT n, 52, CASE WHEN random() < 0.25 THEN 'completed' ELSE 'studying' END, DATE '2028-01-04'
      FROM generate_series(101, 107) AS n;`],
  ["Bài tổng kết — cập nhật và kiểm tra giao dịch", `${reset}
    INSERT INTO lab_students VALUES (1, 'An');
    INSERT INTO lab_students SELECT n, 'Học viên ' || n FROM generate_series(100, 165) AS n;
    INSERT INTO lab_courses VALUES (20, 'SQL phân tích', 9), (30, 'Khóa khác', 12);
    INSERT INTO lab_enrollments VALUES (1, 20, 'studying', DATE '2028-01-05'), (1, 30, 'completed', DATE '2028-01-05');
    INSERT INTO lab_enrollments
      SELECT n, 20, 'completed', DATE '2028-01-06' FROM generate_series(100, 102 + floor(random() * 60)::int) AS n;
    INSERT INTO lab_enrollments
      SELECT student_id, 30, 'studying', DATE '2028-01-07' FROM lab_students WHERE student_id >= 100;`],
]);
