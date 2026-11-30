## Thiết kế bảng và nạp dữ liệu

### Mục tiêu

Tạo một danh mục khóa học, danh sách học viên và bảng ghi danh. Khóa chính nhận diện từng hàng. Hai khóa ngoại trong bảng ghi danh nối học viên với khóa học. Khóa chính ghép ngăn một người ghi danh hai lần vào cùng một khóa.

Dùng mục **Ví dụ minh họa** để xem cách tạo bảng và nạp dữ liệu. Mỗi lượt chạy trong web bắt đầu từ trạng thái mẫu. Nếu dùng pgAdmin hoặc psql, hãy chạy khối dưới đây một lần rồi giữ nguyên kết nối cho các bài sau vì bảng tạm biến mất khi ngắt kết nối.

~~~sql
CREATE TEMP TABLE lab_students (
  student_id integer PRIMARY KEY,
  full_name text NOT NULL
);

CREATE TEMP TABLE lab_courses (
  course_id integer PRIMARY KEY,
  title text NOT NULL,
  duration_hours integer NOT NULL CHECK (duration_hours > 0)
);

CREATE TEMP TABLE lab_enrollments (
  student_id integer REFERENCES lab_students (student_id),
  course_id integer REFERENCES lab_courses (course_id),
  status text NOT NULL CHECK (status IN ('studying', 'completed')),
  enrolled_on date NOT NULL,
  PRIMARY KEY (student_id, course_id)
);

INSERT INTO lab_students (student_id, full_name) VALUES
  (1, 'An'), (2, 'Bình'), (3, 'Chi'), (4, 'Dũng');

INSERT INTO lab_courses (course_id, title, duration_hours) VALUES
  (10, 'PostgreSQL cơ bản', 8),
  (20, 'SQL phân tích', 12),
  (30, 'Python cho dữ liệu', 16),
  (40, 'Git thực hành', 4);

INSERT INTO lab_enrollments (student_id, course_id, status, enrolled_on) VALUES
  (1, 10, 'completed', DATE '2026-11-01'),
  (1, 20, 'studying',  DATE '2026-11-03'),
  (2, 10, 'completed', DATE '2026-11-02'),
  (2, 20, 'completed', DATE '2026-11-04'),
  (3, 30, 'studying',  DATE '2026-11-05');

SELECT count(*) AS enrollments FROM lab_enrollments;
~~~

Kết quả dự kiến là **5 lượt ghi danh**.

### Bài tập

Cột nào cho phép một học viên học nhiều khóa, nhưng ngăn ghi danh lại cùng một khóa?

Quan sát cách hai trường nhận diện một lượt ghi danh khi được dùng cùng nhau.

### Đáp án

Khóa chính gồm cặp **student_id, course_id**. Thử lý giải vì sao đặt khóa chính chỉ trên student_id sẽ chặn lượt ghi danh thứ hai của An.

## Lọc dữ liệu và kết hợp bảng

### Mục tiêu

Truy vấn danh sách học viên đã hoàn thành từng khóa. Dùng JOIN để lấy tên từ hai bảng danh mục, WHERE để chọn trạng thái và ORDER BY để kết quả có thứ tự ổn định.

~~~sql
SELECT s.full_name, c.title, e.enrolled_on
FROM lab_enrollments AS e
JOIN lab_students AS s ON s.student_id = e.student_id
JOIN lab_courses AS c ON c.course_id = e.course_id
WHERE e.status = 'completed'
ORDER BY c.course_id, s.student_id;
~~~

| Học viên | Khóa học | Ghi danh |
| --- | --- | --- |
| An | PostgreSQL cơ bản | 2026-11-01 |
| Bình | PostgreSQL cơ bản | 2026-11-02 |
| Bình | SQL phân tích | 2026-11-04 |

### Bài tập

Tìm học viên chưa đăng ký khóa nào.

Bắt đầu từ danh sách học viên. Xem phép nối nào có thể giữ cả những học viên chưa có hàng tương ứng ở bảng ghi danh.

### Đáp án

LEFT JOIN giữ lại hàng của học viên dù bảng ghi danh chưa có hàng tương ứng.

~~~sql
SELECT s.full_name
FROM lab_students AS s
LEFT JOIN lab_enrollments AS e ON e.student_id = s.student_id
WHERE e.student_id IS NULL
ORDER BY s.student_id;
~~~

Kết quả dự kiến là **Dũng**.

## Thống kê tiến độ theo khóa

### Mục tiêu

Lập báo cáo cho cả những khóa chưa có học viên. COUNT(e.student_id) chỉ đếm các lượt ghi danh thật. FILTER giới hạn riêng số lượt hoàn thành. NULLIF tránh phép chia cho 0 và COALESCE hiển thị 0,0% cho khóa chưa có lượt ghi danh.

~~~sql
SELECT
  c.title,
  count(e.student_id) AS enrolled,
  count(*) FILTER (WHERE e.status = 'completed') AS completed,
  coalesce(
    round(
      100.0 * count(*) FILTER (WHERE e.status = 'completed')
      / nullif(count(e.student_id), 0),
      1
    ),
    0.0
  ) AS completion_pct
FROM lab_courses AS c
LEFT JOIN lab_enrollments AS e ON e.course_id = c.course_id
GROUP BY c.course_id, c.title
ORDER BY c.course_id;
~~~

| Khóa học | Ghi danh | Hoàn thành | Tỷ lệ (%) |
| --- | ---: | ---: | ---: |
| PostgreSQL cơ bản | 2 | 2 | 100,0 |
| SQL phân tích | 2 | 1 | 50,0 |
| Python cho dữ liệu | 1 | 0 | 0,0 |
| Git thực hành | 0 | 0 | 0,0 |

### Bài tập

Chỉ giữ các khóa có từ 2 lượt ghi danh.

Xác định tổng lượt ghi danh của từng khóa trước khi lọc theo ngưỡng.

### Đáp án

Thêm HAVING giữa GROUP BY và ORDER BY như trong truy vấn dưới đây. Kết quả gồm PostgreSQL cơ bản và SQL phân tích.

~~~sql
SELECT
  c.title,
  count(e.student_id) AS enrolled,
  count(*) FILTER (WHERE e.status = 'completed') AS completed,
  coalesce(
    round(
      100.0 * count(*) FILTER (WHERE e.status = 'completed')
      / nullif(count(e.student_id), 0),
      1
    ),
    0.0
  ) AS completion_pct
FROM lab_courses AS c
LEFT JOIN lab_enrollments AS e ON e.course_id = c.course_id
GROUP BY c.course_id, c.title
HAVING count(e.student_id) >= 2
ORDER BY c.course_id;
~~~

## Bài tổng kết — cập nhật và kiểm tra giao dịch

### Yêu cầu

An vừa hoàn thành **SQL phân tích**. Cập nhật đúng một lượt ghi danh, kiểm tra trạng thái mới, rồi hoàn tác để có thể chạy lại bài.

Trả về ba bảng theo thứ tự: lượt ghi danh vừa cập nhật (ID học viên, ID khóa, trạng thái), tổng số lượt hoàn thành của khóa, và trạng thái của lượt ghi danh sau khi hoàn tác.

Tách kiểm tra thành hai thời điểm, khi thay đổi còn hiệu lực trong giao dịch và sau khi hoàn tác.

### Đáp án

~~~sql
BEGIN;

UPDATE lab_enrollments
SET status = 'completed'
WHERE student_id = 1 AND course_id = 20 AND status = 'studying'
RETURNING student_id, course_id, status;

SELECT count(*) FILTER (WHERE status = 'completed') AS completed
FROM lab_enrollments
WHERE course_id = 20;

ROLLBACK;

SELECT status
FROM lab_enrollments
WHERE student_id = 1 AND course_id = 20;
~~~

**Tự kiểm tra**

- UPDATE trả đúng một hàng của An với trạng thái completed.
- Trước ROLLBACK, SQL phân tích có 2 lượt hoàn thành.
- Sau ROLLBACK, trạng thái của An trở lại studying.

Đọc thêm trong [hướng dẫn SQL chính thức của PostgreSQL](https://www.postgresql.org/docs/current/tutorial-sql.html).
