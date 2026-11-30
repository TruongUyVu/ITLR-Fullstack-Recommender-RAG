export function sqlDatasetHintSteps(authoredHints) {
  return [
    "Dùng bảng và cột trong đề để tính kết quả. Kiểm tra các giá trị hoặc danh sách bạn đã nhập cố định.",
    ...authoredHints,
    "Đọc lại đề và kiểm tra thứ tự cột, điều kiện lọc và cách nối các bảng.",
    "Thử câu lệnh với trường hợp có nhiều bản ghi, thiếu bản ghi hoặc có giá trị NULL nếu đề bài cho phép.",
  ].slice(0, 3);
}

const errorHints = {
  "42601": [
    "PostgreSQL chưa đọc được cú pháp của câu lệnh. Bắt đầu ở vị trí được báo lỗi.",
    "Kiểm tra ký tự ngay trước vị trí đó. Dấu phẩy, dấu ngoặc hoặc dấu nháy bị thiếu thường làm lỗi xuất hiện ở từ kế tiếp.",
    "Thử chạy một câu lệnh ngắn trước, rồi thêm lại từng mệnh đề để tìm đoạn gây lỗi.",
  ],
  "42P01": [
    "PostgreSQL không tìm thấy một bảng hoặc bí danh mà câu lệnh đang gọi.",
    "Đối chiếu tên ở FROM và JOIN với các bảng mẫu trong bài. Nếu đặt bí danh, kiểm tra cách dùng bí danh ở các mệnh đề sau.",
    "Chạy riêng phần FROM với một vài cột. Nối thêm từng bảng và kiểm tra lại sau mỗi lần.",
  ],
  "42703": [
    "Câu lệnh gọi một cột PostgreSQL không tìm thấy.",
    "Kiểm tra tên cột, bảng hoặc bí danh đứng trước dấu chấm. Xem thêm bí danh của SELECT có được dùng đúng phạm vi hay không.",
    "Chạy SELECT với vài cột có sẵn trong bảng trước. Thêm lại từng biểu thức để tìm tên bị sai.",
  ],
  "42702": [
    "Có nhiều bảng cung cấp cùng một tên cột.",
    "Xác định cột cần lấy thuộc bảng nào và đối chiếu bí danh trong FROM hoặc JOIN.",
    "Thêm bí danh bảng trước tên cột tại chỗ lỗi rồi kiểm tra các chỗ khác dùng cùng tên.",
  ],
  "42803": [
    "Câu lệnh đang trộn cột thông thường với phép tổng hợp.",
    "Xác định mỗi dòng kết quả đại diện cho nhóm nào. Đối chiếu các cột trong SELECT với GROUP BY.",
    "Chạy thử truy vấn với khóa nhóm và một phép đếm. Sau đó mới thêm cột và điều kiện còn lại.",
  ],
  "42883": [
    "PostgreSQL chưa tìm được hàm hoặc toán tử phù hợp với giá trị đang truyền vào.",
    "Đối chiếu tên hàm, số lượng tham số và kiểu dữ liệu của từng tham số.",
    "Dùng pg_typeof trên biểu thức đang nghi ngờ để xem kiểu dữ liệu trước khi chọn cách chuyển kiểu.",
  ],
  "22012": [
    "Một phép chia có mẫu số bằng 0.",
    "Chạy riêng biểu thức mẫu số để xác định nhóm hoặc dòng nào cho kết quả bằng 0.",
    "Quyết định giá trị cần hiển thị khi không thể tính tỷ lệ. Sau đó xử lý riêng trường hợp đó.",
  ],
  "23505": [
    "Có giá trị khóa bị lặp khi thêm hoặc sửa dữ liệu.",
    "Kiểm tra các cột tạo thành khóa chính hoặc ràng buộc UNIQUE trong bài.",
    "So sánh từng bộ giá trị khóa trong dữ liệu thêm mới với dữ liệu hiện có.",
  ],
  "23503": [
    "Một giá trị khóa ngoại chưa có bản ghi tương ứng.",
    "Kiểm tra các ID ở bảng ghi danh với ID ở bảng học viên và bảng khóa học.",
    "Xem lại thứ tự tạo dữ liệu. Hàng được tham chiếu cần có trước khi thêm hàng dùng khóa ngoại.",
  ],
};

function errorSteps(actual, sql) {
  const steps = errorHints[actual.code] || [
    "Đọc thông báo PostgreSQL ở phần kết quả và xác định câu lệnh đang gặp lỗi.",
    "Tách câu lệnh ra và kiểm tra từng phần, bắt đầu từ bảng, cột và biểu thức được nhắc tới.",
    "Chạy phiên bản nhỏ nhất cho tới khi hợp lệ, rồi thêm lại từng điều kiện hoặc phép tính.",
  ];
  const position = actual.position;
  if (actual.code !== "42601" || !Number.isInteger(position) || position < 1) return steps;

  const lines = [...sql].slice(0, position - 1).join("").split("\n");
  return [
    "Kiểm tra quanh dòng " + lines.length + ", cột " + ([...lines.at(-1)].length + 1) + " trong câu SQL đã chạy.",
    ...steps.slice(1),
  ];
}

function rowSteps(issue, table) {
  const change = issue.different[0];
  if (change) {
    const columns = change.columns.slice(0, 3)
      .map((index) => table.fields[index]?.slice(0, 50) || "cột " + (index + 1));
    const numeric = columns.some((name) => /count|enrolled|completed|pct|rate/i.test(name));
    return [
      "Bắt đầu từ dòng " + (change.actual + 1) + " trong kết quả của bạn. Dòng này có ít nhất một giá trị lệch.",
      "Kiểm tra cách tạo giá trị ở " + (columns.length === 1 ? "cột " : "các cột ") + columns.join(", ") + ".",
      numeric
        ? "Chạy riêng các giá trị đầu vào của phép tính trên dòng đó. Kiểm tra nhóm đang được đếm, điều kiện lọc và kiểu số trước khi tính kết quả cuối."
        : "Chạy riêng phép nối, điều kiện lọc hoặc biểu thức tạo ra dòng đó. Kiểm tra các giá trị trung gian rồi chạy lại toàn bộ câu.",
    ];
  }
  if (issue.missing.length && issue.extra.length) return [
    "Kết quả vừa thiếu vừa thừa dòng. Hãy xem các dòng đang được giữ lại bởi truy vấn.",
    "Đối chiếu điều kiện ở ON với WHERE. Kiểm tra xem điều kiện đang lọc bản ghi gốc hay hàng sau phép nối.",
    "Chạy phần nối trước rồi thêm từng điều kiện. Quan sát dòng nào xuất hiện hoặc biến mất sau mỗi bước.",
  ];
  if (issue.missing.length) return [
    "Kết quả đang thiếu dòng. Xem có nhóm nào bị loại trước khi trả kết quả hay không.",
    "Kiểm tra xem JOIN, WHERE hoặc HAVING có loại mất hàng cần giữ, nhất là hàng không có bản ghi nối.",
    "Tạm bỏ từng điều kiện để xem số dòng thay đổi thế nào. Bật lại điều kiện theo đúng mục tiêu của bài.",
  ];
  return [
    "Kết quả có dòng thừa. Bắt đầu ở dòng " + (issue.extra[0] + 1) + " trong bảng của bạn.",
    "Kiểm tra dòng này xuất hiện vì chưa lọc đủ hay vì một hàng nối với nhiều hàng khác.",
    "Thử hiển thị các khóa của hai bảng trước khi tổng hợp. Nếu cùng một khóa xuất hiện nhiều lần, kiểm tra lại điều kiện nối.",
  ];
}

export function sqlHintSteps({ actual, comparison, sql }) {
  if (actual.error) return errorSteps(actual, sql);
  const issue = comparison?.issues?.[0];
  if (issue?.kind === "rows") return rowSteps(issue, actual.tables[issue.index]);
  if (issue?.kind === "columns") return [
    "Bảng " + (issue.index + 1) + " có số cột chưa khớp yêu cầu.",
    "Đọc lại đề bài rồi viết ra mỗi cột cần trả về theo đúng thứ tự.",
    "Kiểm tra danh sách SELECT hoặc RETURNING, đặc biệt khi dùng dấu * hoặc cột hỗ trợ để thử nghiệm.",
  ];
  if (issue?.kind === "missing-table" || issue?.kind === "extra-table") return [
    "Kiểm tra số bảng kết quả và thứ tự xuất hiện của chúng.",
    "Mỗi SELECT hoặc câu lệnh có RETURNING có thể tạo thêm một bảng kết quả.",
    "Chạy từng câu lệnh riêng. Đối chiếu mỗi bảng tạo ra với từng yêu cầu trong đề.",
  ];
  return [];
}
