# Project Summary

This project aims to develop a simple messaging system with API's and frontend UI's in multiple languages.

## Code Standards and Guidelines

### General
1. Use PM2 to manage processes
2. Simpler is better
3. Use meaningful variable names
4. Follow the DRY principle
5. Write modular and reusable code
6. Use version control (e.g., Git)
7. Write clear and concise documentation, no emojis
8. Test code thoroughly
9. Follow security best practices
10. Keep your dependencies up to date

### API Guidelines


## PR Review Guidelines
- Every route must include an explicit auth middleware or be listed in `PUBLIC_ROUTES`.

### General
- Ensure code follows the established guidelines
- Check for code quality and maintainability
- Verify that new features are well-tested
- Review documentation and ensure it is clear and concise
- Ensure security best practices are followed
- Verify that dependencies are up to date

### API Contracts and Versioning
- Block breaking changes—such as removing fields, changing data types, or adding required parameters—unless the endpoint is explicitly versioned or marked with a breaking-change indicator.
-  Require every new or modified endpoint to explicitly declare its auth middleware, scope, or role guard. Flag endpoints that default to public access without an explicit override comment.

### Security & Data Integrity
- Every route must include an explicit auth middleware or be listed in `PUBLIC_ROUTES`.
- Flag any endpoint that accepts raw request bodies without schema validation.
- Database writes spanning multiple tables must be wrapped in a transaction block.
