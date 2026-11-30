import { randomInt, randomUUID } from "node:crypto";

const offset = randomInt(1000, 1000000);
const tokens = Array.from({ length: 9 }, () => randomUUID().slice(0, 12));
const completedEnrollments = randomInt(2, 21);

// Each case starts with the lesson schema. Replace sample rows in one statement
// so the same constraints and foreign keys apply to both runs.
const reset = "TRUNCATE lab_enrollments, lab_students, lab_courses;";
export const postgreSqlHiddenCases = new Map([
  ["Thiết kế bảng và nạp dữ liệu", `${reset}
    INSERT INTO lab_students VALUES (${offset + 1}, 'Học viên ${tokens[0]}'), (${offset + 2}, 'Học viên ${tokens[1]}');
    INSERT INTO lab_courses VALUES (${offset + 3}, 'Khóa ${tokens[2]}', 12), (${offset + 4}, 'Khóa ${tokens[3]}', 7);
    INSERT INTO lab_enrollments VALUES
      (${offset + 2}, ${offset + 3}, 'studying', DATE '2027-03-10'),
      (${offset + 1}, ${offset + 3}, 'completed', DATE '2027-03-10'),
      (${offset + 2}, ${offset + 4}, 'completed', DATE '2027-02-21');`],
  ["Lọc dữ liệu và kết hợp bảng", `${reset}
    INSERT INTO lab_students VALUES
      (8, 'Học viên ${tokens[4]}'), (9, 'Học viên ${tokens[5]}'), (10, 'Học viên ${tokens[6]}');
    INSERT INTO lab_courses VALUES (31, 'Khóa ${tokens[2]}', 13), (32, 'Khóa ${tokens[3]}', 6);
    INSERT INTO lab_enrollments VALUES
      (9, 31, 'studying', DATE '2027-04-11'), (9, 32, 'completed', DATE '2027-04-12');`],
  ["Thống kê tiến độ theo khóa", `${reset}
    INSERT INTO lab_students VALUES (11, 'Học viên A'), (12, 'Học viên B'), (13, 'Học viên C');
    INSERT INTO lab_courses VALUES
      (41, 'Khóa ${tokens[7]}', 4), (42, 'Khóa ${tokens[8]}', 6), (43, 'Một lượt', 10), (44, 'Chưa có lượt', 8);
    INSERT INTO lab_enrollments VALUES
      (11, 41, 'completed', DATE '2027-05-01'), (12, 41, 'studying', DATE '2027-05-02'),
      (13, 41, 'studying', DATE '2027-05-03'), (12, 42, 'studying', DATE '2027-05-03'),
      (13, 42, 'studying', DATE '2027-05-04'), (11, 43, 'completed', DATE '2027-05-05');`],
  ["Bài tổng kết — cập nhật và kiểm tra giao dịch", `${reset}
    INSERT INTO lab_students VALUES (1, 'An'), (7, 'Học viên khác');
    INSERT INTO lab_students SELECT id, 'Học viên ' || id FROM generate_series(100, ${99 + completedEnrollments}) AS id;
    INSERT INTO lab_courses VALUES (20, 'SQL phân tích', 9), (30, 'Khóa khác', 12);
    INSERT INTO lab_enrollments VALUES
      (1, 20, 'studying', DATE '2027-06-01'), (1, 30, 'studying', DATE '2027-06-02'),
      (7, 20, 'studying', DATE '2027-06-03'), (7, 30, 'completed', DATE '2027-06-04');
    INSERT INTO lab_enrollments
      SELECT student_id, 20, 'completed', DATE '2027-06-05' FROM lab_students WHERE student_id >= 100;`],
]);
