fn main() {
    let document = labello_api::handlers::openapi_document();
    println!("{}", serde_json::to_string_pretty(&document).unwrap());
}
